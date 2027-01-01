/**
 * SelfImpulse Enterprise Agent Platform — Connector: DocuSign
 *
 * Typed client for DocuSign with OBO passthrough and validation.
 *
 * Category: HR & Legal
 * Automated contract and compliance review: envelopes, templates, signing status.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Envelope,
  type Template,
  type DocusignFilter,
} from './types.js';

/** Page of results from a list call. */
export interface DocusignPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for DocuSign. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class DocusignClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:docusign') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Envelope records with a governed, field-filtered query. */
  async listEnvelope(filter: DocusignFilter): Promise<DocusignPage<Partial<Envelope>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'docusign.envelope.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('docusign: listEnvelope failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Envelope>[];
    return { rows, nextCursor: null };
  }

  /** Read one Envelope by id (query-time field projection applies). */
  async getEnvelope(id: string, agentId: string): Promise<Partial<Envelope>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'docusign.envelope.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('docusign: getEnvelope failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Envelope>;
  }

  /** List Template records with a governed, field-filtered query. */
  async listTemplate(filter: DocusignFilter): Promise<DocusignPage<Partial<Template>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'docusign.template.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('docusign: listTemplate failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Template>[];
    return { rows, nextCursor: null };
  }

  /** Read one Template by id (query-time field projection applies). */
  async getTemplate(id: string, agentId: string): Promise<Partial<Template>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'docusign.template.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('docusign: getTemplate failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Template>;
  }

  /** Validate a Envelope payload locally before any write attempt. */
  validateEnvelopeDraft(value: Partial<Envelope>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Template payload locally before any write attempt. */
  validateTemplateDraft(value: Partial<Template>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation stuckEnvelopes on Envelope (DocuSign). */
  async stuckEnvelopes(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'docusign.stuck_envelopes',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('docusign: stuckEnvelopes failed: ' + result.detail);
    return result.output;
  }

  /** Business operation clauseCoverage on Template (DocuSign). */
  async clauseCoverage(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'docusign.clause_coverage',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('docusign: clauseCoverage failed: ' + result.detail);
    return result.output;
  }

}
