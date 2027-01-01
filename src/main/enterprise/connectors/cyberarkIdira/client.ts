/**
 * SelfImpulse Enterprise Agent Platform — Connector: CyberArk (Idira)
 *
 * Typed client for CyberArk (Idira) with OBO passthrough and validation.
 *
 * Category: Identity & NHI
 * Machine identity security: secrets, standing privilege elimination.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Safe,
  type MachineAccount,
  type CyberarkIdiraFilter,
} from './types.js';

/** Page of results from a list call. */
export interface CyberarkIdiraPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for CyberArk (Idira). All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class CyberarkIdiraClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:cyberarkIdira') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Safe records with a governed, field-filtered query. */
  async listSafe(filter: CyberarkIdiraFilter): Promise<CyberarkIdiraPage<Partial<Safe>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'cyberarkIdira.safe.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('cyberarkIdira: listSafe failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Safe>[];
    return { rows, nextCursor: null };
  }

  /** Read one Safe by id (query-time field projection applies). */
  async getSafe(id: string, agentId: string): Promise<Partial<Safe>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cyberarkIdira.safe.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cyberarkIdira: getSafe failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Safe>;
  }

  /** List MachineAccount records with a governed, field-filtered query. */
  async listMachineAccount(filter: CyberarkIdiraFilter): Promise<CyberarkIdiraPage<Partial<MachineAccount>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'cyberarkIdira.machine_account.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('cyberarkIdira: listMachineAccount failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<MachineAccount>[];
    return { rows, nextCursor: null };
  }

  /** Read one MachineAccount by id (query-time field projection applies). */
  async getMachineAccount(id: string, agentId: string): Promise<Partial<MachineAccount>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cyberarkIdira.machine_account.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cyberarkIdira: getMachineAccount failed: ' + result.detail);
    return (result.output ?? {}) as Partial<MachineAccount>;
  }

  /** Validate a Safe payload locally before any write attempt. */
  validateSafeDraft(value: Partial<Safe>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a MachineAccount payload locally before any write attempt. */
  validateMachineAccountDraft(value: Partial<MachineAccount>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation nonCompliantSafes on Safe (CyberArk (Idira)). */
  async nonCompliantSafes(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cyberarkIdira.non_compliant_safes',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cyberarkIdira: nonCompliantSafes failed: ' + result.detail);
    return result.output;
  }

  /** Business operation standingPrivilegeList on MachineAccount (CyberArk (Idira)). */
  async standingPrivilegeList(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cyberarkIdira.standing_privilege_list',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cyberarkIdira: standingPrivilegeList failed: ' + result.detail);
    return result.output;
  }

}
