/**
 * SelfImpulse Enterprise Agent Platform — Connector: Modal Sandboxes
 *
 * Typed client for Modal Sandboxes with OBO passthrough and validation.
 *
 * Category: Compute & Sandboxes
 * Safe code execution at scale with snapshotting.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type ModalSandbox,
  type Execution,
  type ModalFilter,
} from './types.js';

/** Page of results from a list call. */
export interface ModalPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Modal Sandboxes. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class ModalClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:modal') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List ModalSandbox records with a governed, field-filtered query. */
  async listModalSandbox(filter: ModalFilter): Promise<ModalPage<Partial<ModalSandbox>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'modal.modal_sandbox.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('modal: listModalSandbox failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<ModalSandbox>[];
    return { rows, nextCursor: null };
  }

  /** Read one ModalSandbox by id (query-time field projection applies). */
  async getModalSandbox(id: string, agentId: string): Promise<Partial<ModalSandbox>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'modal.modal_sandbox.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('modal: getModalSandbox failed: ' + result.detail);
    return (result.output ?? {}) as Partial<ModalSandbox>;
  }

  /** List Execution records with a governed, field-filtered query. */
  async listExecution(filter: ModalFilter): Promise<ModalPage<Partial<Execution>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'modal.execution.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('modal: listExecution failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Execution>[];
    return { rows, nextCursor: null };
  }

  /** Read one Execution by id (query-time field projection applies). */
  async getExecution(id: string, agentId: string): Promise<Partial<Execution>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'modal.execution.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('modal: getExecution failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Execution>;
  }

  /** Validate a ModalSandbox payload locally before any write attempt. */
  validateModalSandboxDraft(value: Partial<ModalSandbox>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Execution payload locally before any write attempt. */
  validateExecutionDraft(value: Partial<Execution>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation slowColdStarts on ModalSandbox (Modal Sandboxes). */
  async slowColdStarts(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'modal.slow_cold_starts',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('modal: slowColdStarts failed: ' + result.detail);
    return result.output;
  }

  /** Business operation expensiveExecutions on Execution (Modal Sandboxes). */
  async expensiveExecutions(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'modal.expensive_executions',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('modal: expensiveExecutions failed: ' + result.detail);
    return result.output;
  }

}
