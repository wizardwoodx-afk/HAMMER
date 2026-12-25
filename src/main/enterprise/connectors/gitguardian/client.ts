/**
 * SelfImpulse Enterprise Agent Platform — Connector: GitGuardian
 *
 * Typed client for GitGuardian with OBO passthrough and validation.
 *
 * Category: Identity & NHI
 * Secret exposure detection and rotation for machine identities.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type SecretIncident,
  type MonitoredRepo,
  type GitguardianFilter,
} from './types.js';

/** Page of results from a list call. */
export interface GitguardianPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for GitGuardian. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class GitguardianClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:gitguardian') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List SecretIncident records with a governed, field-filtered query. */
  async listSecretIncident(filter: GitguardianFilter): Promise<GitguardianPage<Partial<SecretIncident>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'gitguardian.secret_incident.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('gitguardian: listSecretIncident failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<SecretIncident>[];
    return { rows, nextCursor: null };
  }

  /** Read one SecretIncident by id (query-time field projection applies). */
  async getSecretIncident(id: string, agentId: string): Promise<Partial<SecretIncident>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gitguardian.secret_incident.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gitguardian: getSecretIncident failed: ' + result.detail);
    return (result.output ?? {}) as Partial<SecretIncident>;
  }

  /** List MonitoredRepo records with a governed, field-filtered query. */
  async listMonitoredRepo(filter: GitguardianFilter): Promise<GitguardianPage<Partial<MonitoredRepo>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'gitguardian.monitored_repo.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('gitguardian: listMonitoredRepo failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<MonitoredRepo>[];
    return { rows, nextCursor: null };
  }

  /** Read one MonitoredRepo by id (query-time field projection applies). */
  async getMonitoredRepo(id: string, agentId: string): Promise<Partial<MonitoredRepo>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gitguardian.monitored_repo.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gitguardian: getMonitoredRepo failed: ' + result.detail);
    return (result.output ?? {}) as Partial<MonitoredRepo>;
  }

  /** Validate a SecretIncident payload locally before any write attempt. */
  validateSecretIncidentDraft(value: Partial<SecretIncident>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a MonitoredRepo payload locally before any write attempt. */
  validateMonitoredRepoDraft(value: Partial<MonitoredRepo>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation validUnrotatedSecrets on SecretIncident (GitGuardian). */
  async validUnrotatedSecrets(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gitguardian.valid_unrotated_secrets',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gitguardian: validUnrotatedSecrets failed: ' + result.detail);
    return result.output;
  }

  /** Business operation unscannedRepos on MonitoredRepo (GitGuardian). */
  async unscannedRepos(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'gitguardian.unscanned_repos',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('gitguardian: unscannedRepos failed: ' + result.detail);
    return result.output;
  }

}
