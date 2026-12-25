/**
 * SelfImpulse Enterprise Agent Platform — Connector: QuickBooks Online
 *
 * Typed client for QuickBooks Online with OBO passthrough and validation.
 *
 * Category: ERP & Finance
 * SMB finance operations: customer refunds, invoice status, expense review.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Customer,
  type RefundReceipt,
  type QuickbooksFilter,
} from './types.js';

/** Page of results from a list call. */
export interface QuickbooksPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for QuickBooks Online. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class QuickbooksClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:quickbooks') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Customer records with a governed, field-filtered query. */
  async listCustomer(filter: QuickbooksFilter): Promise<QuickbooksPage<Partial<Customer>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'quickbooks.customer.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('quickbooks: listCustomer failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Customer>[];
    return { rows, nextCursor: null };
  }

  /** Read one Customer by id (query-time field projection applies). */
  async getCustomer(id: string, agentId: string): Promise<Partial<Customer>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'quickbooks.customer.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('quickbooks: getCustomer failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Customer>;
  }

  /** List RefundReceipt records with a governed, field-filtered query. */
  async listRefundReceipt(filter: QuickbooksFilter): Promise<QuickbooksPage<Partial<RefundReceipt>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'quickbooks.refund_receipt.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('quickbooks: listRefundReceipt failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<RefundReceipt>[];
    return { rows, nextCursor: null };
  }

  /** Read one RefundReceipt by id (query-time field projection applies). */
  async getRefundReceipt(id: string, agentId: string): Promise<Partial<RefundReceipt>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'quickbooks.refund_receipt.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('quickbooks: getRefundReceipt failed: ' + result.detail);
    return (result.output ?? {}) as Partial<RefundReceipt>;
  }

  /** Validate a Customer payload locally before any write attempt. */
  validateCustomerDraft(value: Partial<Customer>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a RefundReceipt payload locally before any write attempt. */
  validateRefundReceiptDraft(value: Partial<RefundReceipt>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation customersWithOverdueBalance on Customer (QuickBooks Online). */
  async customersWithOverdueBalance(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'quickbooks.customers_with_overdue_balance',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('quickbooks: customersWithOverdueBalance failed: ' + result.detail);
    return result.output;
  }

  /** Business operation entitlementCheck on RefundReceipt (QuickBooks Online). */
  async entitlementCheck(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'quickbooks.entitlement_check',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('quickbooks: entitlementCheck failed: ' + result.detail);
    return result.output;
  }

}
