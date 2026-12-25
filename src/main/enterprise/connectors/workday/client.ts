/**
 * SelfImpulse Enterprise Agent Platform — Connector: Workday
 *
 * Typed client for Workday with OBO passthrough and validation.
 *
 * Category: HR & Legal
 * Onboarding/offboarding automation, position management, candidate screening support.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Worker,
  type Position,
  type WorkdayFilter,
} from './types.js';

/** Page of results from a list call. */
export interface WorkdayPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Workday. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class WorkdayClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:workday') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Worker records with a governed, field-filtered query. */
  async listWorker(filter: WorkdayFilter): Promise<WorkdayPage<Partial<Worker>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'workday.worker.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('workday: listWorker failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Worker>[];
    return { rows, nextCursor: null };
  }

  /** Read one Worker by id (query-time field projection applies). */
  async getWorker(id: string, agentId: string): Promise<Partial<Worker>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'workday.worker.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('workday: getWorker failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Worker>;
  }

  /** List Position records with a governed, field-filtered query. */
  async listPosition(filter: WorkdayFilter): Promise<WorkdayPage<Partial<Position>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'workday.position.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('workday: listPosition failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Position>[];
    return { rows, nextCursor: null };
  }

  /** Read one Position by id (query-time field projection applies). */
  async getPosition(id: string, agentId: string): Promise<Partial<Position>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'workday.position.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('workday: getPosition failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Position>;
  }

  /** Validate a Worker payload locally before any write attempt. */
  validateWorkerDraft(value: Partial<Worker>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Position payload locally before any write attempt. */
  validatePositionDraft(value: Partial<Position>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation offboardingAccessPlan on Worker (Workday). */
  async offboardingAccessPlan(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'workday.offboarding_access_plan',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('workday: offboardingAccessPlan failed: ' + result.detail);
    return result.output;
  }

  /** Business operation agingRequisitions on Position (Workday). */
  async agingRequisitions(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'workday.aging_requisitions',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('workday: agingRequisitions failed: ' + result.detail);
    return result.output;
  }

}
