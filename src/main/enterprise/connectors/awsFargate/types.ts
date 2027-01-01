/**
 * SelfImpulse Enterprise Agent Platform — Connector: AWS ECS / Fargate
 *
 * Entity types, filters and validators for AWS ECS / Fargate.
 *
 * Category: Compute & Sandboxes
 * Containerized heavy MCP tool execution in isolated task definitions.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('awsFargate.<tool>'). */
export const CONNECTOR_ID = 'awsFargate';

/** TaskDefinition entity in AWS ECS / Fargate. */
export interface TaskDefinition {
  /** Task family:revision */
  taskDefId: string;
  /** CPU */
  cpuUnits?: number;
  /** Memory */
  memoryMb?: number;
  /** Task role */
  iamRole?: string;
  /** Network mode */
  egress?: string;
  /** Secrets source [CREDENTIALS] */
  secretsArn?: string;
}

/** FargateTask entity in AWS ECS / Fargate. */
export interface FargateTask {
  /** Task id */
  taskId: string;
  /** State */
  status?: string;
  /** Start */
  startedAt?: string;
  /** Stop reason */
  stopCode?: string;
  /** Run cost [FINANCIAL] */
  costUsd?: number;
  /** Owning agent */
  agentId?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  TaskDefinition: ['secretsArn'],
  FargateTask: ['costUsd'],
};

/** Query filter for list operations. */
export interface AwsFargateFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by taskDefId. */
  taskDefId?: string;
  /** Filter by cpuUnits. */
  cpuUnits?: number;
  /** Filter by memoryMb. */
  memoryMb?: number;
  /** Filter by iamRole. */
  iamRole?: string;
  /** Filter by egress. */
  egress?: string;
}

/** Validate a TaskDefinition payload before it is sent to AWS ECS / Fargate. */
export function validateTaskDefinition(value: Partial<TaskDefinition>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.taskDefId || typeof value.taskDefId !== 'string' || (value.taskDefId as string).length === 0) errors.push('taskDefId is required (string)');
  const sensitive = SENSITIVE_FIELDS.TaskDefinition as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a FargateTask payload before it is sent to AWS ECS / Fargate. */
export function validateFargateTask(value: Partial<FargateTask>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.taskId || typeof value.taskId !== 'string' || (value.taskId as string).length === 0) errors.push('taskId is required (string)');
  const sensitive = SENSITIVE_FIELDS.FargateTask as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

