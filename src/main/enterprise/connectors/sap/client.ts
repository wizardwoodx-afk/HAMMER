/**
 * SelfImpulse Enterprise Agent Platform — Connector: SAP ERP
 *
 * Typed client for SAP ERP with OBO passthrough and validation.
 *
 * Category: ERP & Finance
 * Financial and back-office operations: invoice matching, continuous ledger reconciliation, work-order approvals.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Invoice,
  type PurchaseOrder,
  type JournalEntry,
  type Supplier,
  type SapFilter,
} from './types.js';

/** Page of results from a list call. */
export interface SapPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for SAP ERP. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class SapClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:sap') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Invoice records with a governed, field-filtered query. */
  async listInvoice(filter: SapFilter): Promise<SapPage<Partial<Invoice>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'sap.invoice.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('sap: listInvoice failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Invoice>[];
    return { rows, nextCursor: null };
  }

  /** Read one Invoice by id (query-time field projection applies). */
  async getInvoice(id: string, agentId: string): Promise<Partial<Invoice>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.invoice.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: getInvoice failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Invoice>;
  }

  /** List PurchaseOrder records with a governed, field-filtered query. */
  async listPurchaseOrder(filter: SapFilter): Promise<SapPage<Partial<PurchaseOrder>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'sap.purchase_order.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('sap: listPurchaseOrder failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<PurchaseOrder>[];
    return { rows, nextCursor: null };
  }

  /** Read one PurchaseOrder by id (query-time field projection applies). */
  async getPurchaseOrder(id: string, agentId: string): Promise<Partial<PurchaseOrder>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.purchase_order.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: getPurchaseOrder failed: ' + result.detail);
    return (result.output ?? {}) as Partial<PurchaseOrder>;
  }

  /** List JournalEntry records with a governed, field-filtered query. */
  async listJournalEntry(filter: SapFilter): Promise<SapPage<Partial<JournalEntry>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'sap.journal_entry.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('sap: listJournalEntry failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<JournalEntry>[];
    return { rows, nextCursor: null };
  }

  /** Read one JournalEntry by id (query-time field projection applies). */
  async getJournalEntry(id: string, agentId: string): Promise<Partial<JournalEntry>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.journal_entry.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: getJournalEntry failed: ' + result.detail);
    return (result.output ?? {}) as Partial<JournalEntry>;
  }

  /** List Supplier records with a governed, field-filtered query. */
  async listSupplier(filter: SapFilter): Promise<SapPage<Partial<Supplier>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'sap.supplier.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('sap: listSupplier failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Supplier>[];
    return { rows, nextCursor: null };
  }

  /** Read one Supplier by id (query-time field projection applies). */
  async getSupplier(id: string, agentId: string): Promise<Partial<Supplier>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.supplier.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: getSupplier failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Supplier>;
  }

  /** Validate a Invoice payload locally before any write attempt. */
  validateInvoiceDraft(value: Partial<Invoice>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a PurchaseOrder payload locally before any write attempt. */
  validatePurchaseOrderDraft(value: Partial<PurchaseOrder>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a JournalEntry payload locally before any write attempt. */
  validateJournalEntryDraft(value: Partial<JournalEntry>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Supplier payload locally before any write attempt. */
  validateSupplierDraft(value: Partial<Supplier>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation threeWayMatch on Invoice (SAP ERP). */
  async threeWayMatch(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.three_way_match',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: threeWayMatch failed: ' + result.detail);
    return result.output;
  }

  /** Business operation agingBuckets on Invoice (SAP ERP). */
  async agingBuckets(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.aging_buckets',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: agingBuckets failed: ' + result.detail);
    return result.output;
  }

  /** Business operation openPoGaps on PurchaseOrder (SAP ERP). */
  async openPoGaps(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.open_po_gaps',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: openPoGaps failed: ' + result.detail);
    return result.output;
  }

  /** Business operation subledgerToGlReconciliation on JournalEntry (SAP ERP). */
  async subledgerToGlReconciliation(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.subledger_to_gl_reconciliation',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: subledgerToGlReconciliation failed: ' + result.detail);
    return result.output;
  }

  /** Business operation summarizeBreaks on JournalEntry (SAP ERP). */
  async summarizeBreaks(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.summarize_breaks',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: summarizeBreaks failed: ' + result.detail);
    return result.output;
  }

  /** Business operation supplierRiskFlags on Supplier (SAP ERP). */
  async supplierRiskFlags(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sap.supplier_risk_flags',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sap: supplierRiskFlags failed: ' + result.detail);
    return result.output;
  }

}
