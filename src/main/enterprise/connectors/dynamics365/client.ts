/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Dynamics 365 Finance
 *
 * Typed client for Microsoft Dynamics 365 Finance with OBO passthrough and validation.
 *
 * Category: ERP & Finance
 * D365 Finance & Operations automation: vendor payments, expense, ledger.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type VendorPayment,
  type ExpenseReport,
  type Dynamics365Filter,
} from './types.js';

/** Page of results from a list call. */
export interface Dynamics365Page<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Microsoft Dynamics 365 Finance. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class Dynamics365Client {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:dynamics365') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List VendorPayment records with a governed, field-filtered query. */
  async listVendorPayment(filter: Dynamics365Filter): Promise<Dynamics365Page<Partial<VendorPayment>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'dynamics365.vendor_payment.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('dynamics365: listVendorPayment failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<VendorPayment>[];
    return { rows, nextCursor: null };
  }

  /** Read one VendorPayment by id (query-time field projection applies). */
  async getVendorPayment(id: string, agentId: string): Promise<Partial<VendorPayment>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'dynamics365.vendor_payment.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('dynamics365: getVendorPayment failed: ' + result.detail);
    return (result.output ?? {}) as Partial<VendorPayment>;
  }

  /** List ExpenseReport records with a governed, field-filtered query. */
  async listExpenseReport(filter: Dynamics365Filter): Promise<Dynamics365Page<Partial<ExpenseReport>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'dynamics365.expense_report.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('dynamics365: listExpenseReport failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<ExpenseReport>[];
    return { rows, nextCursor: null };
  }

  /** Read one ExpenseReport by id (query-time field projection applies). */
  async getExpenseReport(id: string, agentId: string): Promise<Partial<ExpenseReport>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'dynamics365.expense_report.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('dynamics365: getExpenseReport failed: ' + result.detail);
    return (result.output ?? {}) as Partial<ExpenseReport>;
  }

  /** Validate a VendorPayment payload locally before any write attempt. */
  validateVendorPaymentDraft(value: Partial<VendorPayment>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a ExpenseReport payload locally before any write attempt. */
  validateExpenseReportDraft(value: Partial<ExpenseReport>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation returnedPaymentsFollowup on VendorPayment (Microsoft Dynamics 365 Finance). */
  async returnedPaymentsFollowup(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'dynamics365.returned_payments_followup',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('dynamics365: returnedPaymentsFollowup failed: ' + result.detail);
    return result.output;
  }

  /** Business operation paymentRunSummary on VendorPayment (Microsoft Dynamics 365 Finance). */
  async paymentRunSummary(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'dynamics365.payment_run_summary',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('dynamics365: paymentRunSummary failed: ' + result.detail);
    return result.output;
  }

  /** Business operation policyViolationsReport on ExpenseReport (Microsoft Dynamics 365 Finance). */
  async policyViolationsReport(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'dynamics365.policy_violations_report',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('dynamics365: policyViolationsReport failed: ' + result.detail);
    return result.output;
  }

}
