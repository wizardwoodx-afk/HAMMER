/**
 * SelfImpulse Enterprise Agent Platform
 * src/api/server.ts
 *
 * Assembles the operator API: wires handlers to the platform modules
 * (orchestrator, gates, audit, proactive, connectors, compliance, shadow
 * agents, config). Transport adapters call `invoke()`.
 */

import type { Principal } from './principal.js';
import { RouteRegistry, type ApiRoute } from './routes.js';
import type {
  StartWorkflowRequest, WorkflowStatusResponse, GateSummaryDto, DecideGateRequest,
  AuditQueryRequest, AuditExportRequest, SignalIngestRequest, ProactiveCycleRequest,
  ProactiveOutcomeDto, AutonomyOverrideRequest, ConnectorStatsDto, ComplianceReportDto,
  ShadowFindingDto, AgentInventoryDto, KillAgentRequest, ConfigPostureResponse,
  RoutePreviewRequest, RoutePreviewResponse,
} from './dtos.js';

/** Platform dependencies the API server needs (injected at boot). */
export interface ApiPlatform {
  startWorkflow(principal: Principal, request: StartWorkflowRequest): Promise<{ threadId: string }>;
  workflowStatus(threadId: string): WorkflowStatusResponse | null;
  listGates(tenantId: string): readonly GateSummaryDto[];
  decideGate(principal: Principal, request: DecideGateRequest): { ok: boolean; error?: string };
  queryAudit(principal: Principal, request: AuditQueryRequest): readonly unknown[];
  exportAudit(principal: Principal, request: AuditExportRequest): unknown;
  ingestSignal(request: SignalIngestRequest): { accepted: boolean; deduped: boolean };
  runProactiveCycle(principal: Principal, request: ProactiveCycleRequest): readonly ProactiveOutcomeDto[];
  overrideAutonomy(principal: Principal, request: AutonomyOverrideRequest): { ok: boolean };
  connectorStats(): readonly ConnectorStatsDto[];
  complianceScan(): readonly ComplianceReportDto[];
  shadowFindings(tenantId: string): readonly ShadowFindingDto[];
  agentInventory(tenantId: string): readonly AgentInventoryDto[];
  killAgent(principal: Principal, request: KillAgentRequest): { revoked: number };
  configPosture(): ConfigPostureResponse;
  routePreview(request: RoutePreviewRequest): RoutePreviewResponse;
}

export class OperatorApi {
  readonly registry = new RouteRegistry();
  private readonly platform: ApiPlatform;

  constructor(platform: ApiPlatform) {
    this.platform = platform;
    this.installRoutes();
  }

  /** Handle a request after the transport resolved the principal. */
  async invoke(path: string, method: 'GET' | 'POST', principal: Principal, body?: unknown): Promise<unknown> {
    const auth = this.registry.authorize(path, method, principal);
    if (!auth.allowed) {
      throw new Error('forbidden: ' + (auth.reason ?? 'denied'));
    }
    const handler = this.handlers.get(method + ' ' + path);
    if (!handler) throw new Error('no handler for ' + path);
    return await handler(principal, body ?? {});
  }

  private readonly handlers = new Map<string, (principal: Principal, body: unknown) => Promise<unknown>>();

  private add<Req, Res>(route: ApiRoute<Req, Res>): void {
    this.registry.register(route);
    this.handlers.set(route.method + ' ' + route.path, (principal, body) =>
      route.handler(body as Req, principal),
    );
  }

  private installRoutes(): void {
    // --- Workflows -------------------------------------------------------
    this.add<StartWorkflowRequest, { threadId: string }>({
      method: 'POST', path: '/v1/workflows', riskTier: 'medium', requiredRoles: ['workflow-operator', 'platform-admin'],
      description: 'Start an orchestrated workflow (the MAIN agent spawns sub-agents)',
      handler: async (request, principal) => this.platform.startWorkflow(principal, request),
    });
    this.add<{ threadId: string }, WorkflowStatusResponse | null>({
      method: 'GET', path: '/v1/workflows/:threadId', riskTier: 'low', requiredRoles: [],
      description: 'Fetch workflow status, plan, observations and cost',
      handler: async (request) => this.platform.workflowStatus(request.threadId),
    });

    // --- Gates -----------------------------------------------------------
    this.add<Record<string, never>, readonly GateSummaryDto[]>({
      method: 'GET', path: '/v1/gates', riskTier: 'low', requiredRoles: [],
      description: 'List HITL approval gates (pending first)',
      handler: async (_request, principal) => this.platform.listGates(principal.tenantId),
    });
    this.add<DecideGateRequest, { ok: boolean; error?: string }>({
      method: 'POST', path: '/v1/gates/decide', riskTier: 'high', requiredRoles: ['platform-admin', 'security-admin', 'team-lead'],
      description: 'Approve/reject/cancel an HITL gate',
      handler: async (request, principal) => this.platform.decideGate(principal, request),
    });

    // --- Audit -----------------------------------------------------------
    this.add<AuditQueryRequest, readonly unknown[]>({
      method: 'POST', path: '/v1/audit/query', riskTier: 'low', requiredRoles: [],
      description: 'Query the hash-chained audit log',
      handler: async (request, principal) => this.platform.queryAudit(principal, request),
    });
    this.add<AuditExportRequest, unknown>({
      method: 'POST', path: '/v1/audit/export', riskTier: 'critical', requiredRoles: ['platform-admin', 'compliance-officer'],
      description: 'Export incremental audit batches (HMAC-signed) for SIEM',
      handler: async (request, principal) => this.platform.exportAudit(principal, request),
    });

    // --- Proactive -------------------------------------------------------
    this.add<SignalIngestRequest, { accepted: boolean; deduped: boolean }>({
      method: 'POST', path: '/v1/proactive/signals', riskTier: 'low', requiredRoles: [],
      description: 'Ingest a proactive-mode signal (calendar, ITSM, ERP, sensors)',
      handler: async (request) => this.platform.ingestSignal(request),
    });
    this.add<ProactiveCycleRequest, readonly ProactiveOutcomeDto[]>({
      method: 'POST', path: '/v1/proactive/cycle', riskTier: 'medium', requiredRoles: ['workflow-operator', 'platform-admin'],
      description: 'Run one proactive anticipation cycle',
      handler: async (request, principal) => this.platform.runProactiveCycle(principal, request),
    });
    this.add<AutonomyOverrideRequest, { ok: boolean }>({
      method: 'POST', path: '/v1/proactive/override', riskTier: 'high', requiredRoles: ['platform-admin'],
      description: 'Human override of a past proactive judgement',
      handler: async (request, principal) => this.platform.overrideAutonomy(principal, request),
    });

    // --- Observability ---------------------------------------------------
    this.add<Record<string, never>, readonly ConnectorStatsDto[]>({
      method: 'GET', path: '/v1/connectors/stats', riskTier: 'low', requiredRoles: [],
      description: 'Connector routing stats + circuit states',
      handler: async () => this.platform.connectorStats(),
    });
    this.add<Record<string, never>, readonly ComplianceReportDto[]>({
      method: 'GET', path: '/v1/compliance/scan', riskTier: 'low', requiredRoles: [],
      description: 'Compliance readiness scan across all frameworks',
      handler: async () => this.platform.complianceScan(),
    });
    this.add<Record<string, never>, readonly ShadowFindingDto[]>({
      method: 'GET', path: '/v1/shadow-agents', riskTier: 'medium', requiredRoles: ['platform-admin', 'security-admin'],
      description: 'Shadow-agent findings for this tenant',
      handler: async (_request, principal) => this.platform.shadowFindings(principal.tenantId),
    });

    // --- Agents ----------------------------------------------------------
    this.add<Record<string, never>, readonly AgentInventoryDto[]>({
      method: 'GET', path: '/v1/agents', riskTier: 'low', requiredRoles: [],
      description: 'NHI inventory (agents and their lifecycle states)',
      handler: async (_request, principal) => this.platform.agentInventory(principal.tenantId),
    });
    this.add<KillAgentRequest, { revoked: number }>({
      method: 'POST', path: '/v1/agents/kill', riskTier: 'critical', requiredRoles: ['platform-admin', 'security-admin'],
      description: 'Revoke an agent NHI subtree (kill switch)',
      handler: async (request, principal) => this.platform.killAgent(principal, request),
    });

    // --- Config ----------------------------------------------------------
    this.add<Record<string, never>, ConfigPostureResponse>({
      method: 'GET', path: '/v1/config/posture', riskTier: 'low', requiredRoles: [],
      description: 'Security posture summary of the active configuration',
      handler: async () => this.platform.configPosture(),
    });
    this.add<RoutePreviewRequest, RoutePreviewResponse>({
      method: 'POST', path: '/v1/routing/preview', riskTier: 'low', requiredRoles: [],
      description: 'Dry-run: which role/company node handles an objective',
      handler: async (request) => this.platform.routePreview(request),
    });
  }
}
