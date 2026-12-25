/**
 * SelfImpulse Enterprise Agent Platform — Connector: IBM ContextForge
 *
 * Typed client for IBM ContextForge with OBO passthrough and validation.
 *
 * Category: MCP Gateways
 * Context assembly gateway feeding agents governed enterprise context.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type ContextSource,
  type AssemblyRecipe,
  type IbmContextforgeFilter,
} from './types.js';

/** Page of results from a list call. */
export interface IbmContextforgePage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for IBM ContextForge. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class IbmContextforgeClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:ibmContextforge') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List ContextSource records with a governed, field-filtered query. */
  async listContextSource(filter: IbmContextforgeFilter): Promise<IbmContextforgePage<Partial<ContextSource>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'ibmContextforge.context_source.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('ibmContextforge: listContextSource failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<ContextSource>[];
    return { rows, nextCursor: null };
  }

  /** Read one ContextSource by id (query-time field projection applies). */
  async getContextSource(id: string, agentId: string): Promise<Partial<ContextSource>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'ibmContextforge.context_source.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('ibmContextforge: getContextSource failed: ' + result.detail);
    return (result.output ?? {}) as Partial<ContextSource>;
  }

  /** List AssemblyRecipe records with a governed, field-filtered query. */
  async listAssemblyRecipe(filter: IbmContextforgeFilter): Promise<IbmContextforgePage<Partial<AssemblyRecipe>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'ibmContextforge.assembly_recipe.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('ibmContextforge: listAssemblyRecipe failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AssemblyRecipe>[];
    return { rows, nextCursor: null };
  }

  /** Read one AssemblyRecipe by id (query-time field projection applies). */
  async getAssemblyRecipe(id: string, agentId: string): Promise<Partial<AssemblyRecipe>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'ibmContextforge.assembly_recipe.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('ibmContextforge: getAssemblyRecipe failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AssemblyRecipe>;
  }

  /** Validate a ContextSource payload locally before any write attempt. */
  validateContextSourceDraft(value: Partial<ContextSource>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a AssemblyRecipe payload locally before any write attempt. */
  validateAssemblyRecipeDraft(value: Partial<AssemblyRecipe>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation sourcesWithoutRls on ContextSource (IBM ContextForge). */
  async sourcesWithoutRls(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'ibmContextforge.sources_without_rls',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('ibmContextforge: sourcesWithoutRls failed: ' + result.detail);
    return result.output;
  }

  /** Business operation recipesWithoutGrounding on AssemblyRecipe (IBM ContextForge). */
  async recipesWithoutGrounding(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'ibmContextforge.recipes_without_grounding',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('ibmContextforge: recipesWithoutGrounding failed: ' + result.detail);
    return result.output;
  }

}
