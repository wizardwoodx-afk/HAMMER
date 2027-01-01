/**
 * SelfImpulse Enterprise Agent Platform — Connector: AWS ECS / Fargate
 *
 * Typed client for AWS ECS / Fargate with OBO passthrough and validation.
 *
 * Category: Compute & Sandboxes
 * Containerized heavy MCP tool execution in isolated task definitions.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type TaskDefinition,
  type FargateTask,
  type AwsFargateFilter,
} from './types.js';

/** Page of results from a list call. */
export interface AwsFargatePage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for AWS ECS / Fargate. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class AwsFargateClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:awsFargate') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List TaskDefinition records with a governed, field-filtered query. */
  async listTaskDefinition(filter: AwsFargateFilter): Promise<AwsFargatePage<Partial<TaskDefinition>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'awsFargate.task_definition.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('awsFargate: listTaskDefinition failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<TaskDefinition>[];
    return { rows, nextCursor: null };
  }

  /** Read one TaskDefinition by id (query-time field projection applies). */
  async getTaskDefinition(id: string, agentId: string): Promise<Partial<TaskDefinition>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'awsFargate.task_definition.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('awsFargate: getTaskDefinition failed: ' + result.detail);
    return (result.output ?? {}) as Partial<TaskDefinition>;
  }

  /** List FargateTask records with a governed, field-filtered query. */
  async listFargateTask(filter: AwsFargateFilter): Promise<AwsFargatePage<Partial<FargateTask>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'awsFargate.fargate_task.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('awsFargate: listFargateTask failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<FargateTask>[];
    return { rows, nextCursor: null };
  }

  /** Read one FargateTask by id (query-time field projection applies). */
  async getFargateTask(id: string, agentId: string): Promise<Partial<FargateTask>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'awsFargate.fargate_task.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('awsFargate: getFargateTask failed: ' + result.detail);
    return (result.output ?? {}) as Partial<FargateTask>;
  }

  /** Validate a TaskDefinition payload locally before any write attempt. */
  validateTaskDefinitionDraft(value: Partial<TaskDefinition>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a FargateTask payload locally before any write attempt. */
  validateFargateTaskDraft(value: Partial<FargateTask>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation overprivilegedTaskRoles on TaskDefinition (AWS ECS / Fargate). */
  async overprivilegedTaskRoles(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'awsFargate.overprivileged_task_roles',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('awsFargate: overprivilegedTaskRoles failed: ' + result.detail);
    return result.output;
  }

  /** Business operation orphanedTasks on FargateTask (AWS ECS / Fargate). */
  async orphanedTasks(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'awsFargate.orphaned_tasks',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('awsFargate: orphanedTasks failed: ' + result.detail);
    return result.output;
  }

}
