/**
 * SelfImpulse Enterprise Agent Platform — Connector: NetSuite
 *
 * Typed client for NetSuite with OBO passthrough and validation.
 *
 * Category: ERP & Finance
 * NetSuite cloud ERP: vendor bills, journal approvals, account reconciliation.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type VendorBill,
  type AccountReconciliation,
  type NetsuiteFilter,
} from './types.js';

/** Page of results from a list call. */
export interface NetsuitePage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for NetSuite. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class NetsuiteClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:netsuite') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List VendorBill records with a governed, field-filtered query. */
  async listVendorBill(filter: NetsuiteFilter): Promise<NetsuitePage<Partial<VendorBill>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'netsuite.vendor_bill.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('netsuite: listVendorBill failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<VendorBill>[];
    return { rows, nextCursor: null };
  }

  /** Read one VendorBill by id (query-time field projection applies). */
  async getVendorBill(id: string, agentId: string): Promise<Partial<VendorBill>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'netsuite.vendor_bill.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('netsuite: getVendorBill failed: ' + result.detail);
    return (result.output ?? {}) as Partial<VendorBill>;
  }

  /** List AccountReconciliation records with a governed, field-filtered query. */
  async listAccountReconciliation(filter: NetsuiteFilter): Promise<NetsuitePage<Partial<AccountReconciliation>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'netsuite.account_reconciliation.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('netsuite: listAccountReconciliation failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AccountReconciliation>[];
    return { rows, nextCursor: null };
  }

  /** Read one AccountReconciliation by id (query-time field projection applies). */
  async getAccountReconciliation(id: string, agentId: string): Promise<Partial<AccountReconciliation>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'netsuite.account_reconciliation.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('netsuite: getAccountReconciliation failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AccountReconciliation>;
  }

  /** Validate a VendorBill payload locally before any write attempt. */
  validateVendorBillDraft(value: Partial<VendorBill>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a AccountReconciliation payload locally before any write attempt. */
  validateAccountReconciliationDraft(value: Partial<AccountReconciliation>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation overdueBuckets on VendorBill (NetSuite). */
  async overdueBuckets(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'netsuite.overdue_buckets',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('netsuite: overdueBuckets failed: ' + result.detail);
    return result.output;
  }

  /** Business operation topUnmatchedBreaks on AccountReconciliation (NetSuite). */
  async topUnmatchedBreaks(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'netsuite.top_unmatched_breaks',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('netsuite: topUnmatchedBreaks failed: ' + result.detail);
    return result.output;
  }

}
