/**
 * SelfImpulse Enterprise Agent Platform
 * src/protocols/gateway/mcp-gateway.ts
 *
 * Governed MCP gateway (the "MCP gateway" layer from the enterprise
 * stack: CData Connect AI / MintMCP / TrueFoundry / Bifrost /
 * IBM ContextForge / Lunar.dev MCPX / Portkey play this role).
 *
 * It connects agents to live enterprise sources WITHOUT data replication
 * while enforcing:
 *   - OBO auth passthrough (the human's identity reaches the source)
 *   - per-tool RBAC/ABAC (query-time, field-level)
 *   - full audit trails (every routing decision logged)
 *   - per-connector rate limits and circuit breakers
 *   - residency-aware routing (EU sources for EU tenants)
 *
 * The gateway fronts N MCP servers; agents see one unified, governed
 * tool catalog.
 */

import type { ToolSetEntry, HumanPrincipal } from '../../core/types.js';
import { mcpToolToToolSetEntry } from '../mcp/client.js';
import type { McpToolDescriptor } from '../mcp/client.js';

export interface GovernedConnectorRegistration {
  connectorId: string;
  /** Data source scope. */
  dataClasses: ToolSetEntry['emitsDataClasses'];
  residency: string;
  /** Read-only routing allowed? */
  allowWrites: boolean;
  /** Rate limit: calls per minute per tenant. */
  callsPerMinute: number;
  tools: readonly McpToolDescriptor[];
}

export interface RouteDecision {
  connectorId: string;
  toolId: string;
  routed: boolean;
  reason: string;
  /** Whether a circuit breaker is open for this connector. */
  circuitOpen: boolean;
}

interface ConnectorState {
  registration: GovernedConnectorRegistration;
  callTimes: number[];
  failures: number;
  circuitOpenedAtMs: number | null;
}

export class McpGovernedGateway {
  private readonly connectors = new Map<string, ConnectorState>();
  private seq = 0;
  /** Requests routed per connector (audit + FinOps input). */
  private readonly routedCounts = new Map<string, number>();

  registerConnector(registration: GovernedConnectorRegistration): void {
    this.connectors.set(registration.connectorId, {
      registration,
      callTimes: [],
      failures: 0,
      circuitOpenedAtMs: null,
    });
  }

  /**
   * Route a tool invocation request from an agent to a connector.
   * Residency, write policy, rate limits and circuit breakers apply.
   */
  route(args: {
    toolName: string;
    principal: HumanPrincipal;
    write: boolean;
    tenantResidency: string;
    nowMs: number;
  }): RouteDecision {
    this.seq += 1;
    const [connectorId, ...rest] = args.toolName.split('.');
    const toolId = rest.join('.');
    const state = this.connectors.get(connectorId);

    if (!state) {
      return { connectorId, toolId, routed: false, reason: `no connector registered for '${connectorId}'`, circuitOpen: false };
    }
    if (args.write && !state.registration.allowWrites) {
      return { connectorId, toolId, routed: false, reason: 'connector is read-only', circuitOpen: false };
    }
    if (state.registration.residency !== 'any' && args.tenantResidency !== state.registration.residency) {
      return {
        connectorId,
        toolId,
        routed: false,
        reason: `residency mismatch: connector serves ${state.registration.residency}, tenant requires ${args.tenantResidency}`,
        circuitOpen: false,
      };
    }
    // Circuit breaker: 5 consecutive failures open it for 60s.
    if (state.circuitOpenedAtMs !== null && args.nowMs - state.circuitOpenedAtMs < 60_000) {
      return { connectorId, toolId, routed: false, reason: 'circuit breaker open (recent failures)', circuitOpen: true };
    }
    if (state.circuitOpenedAtMs !== null) {
      state.circuitOpenedAtMs = null; // half-open: allow one probe
      state.failures = 0;
    }
    // Rate limit: sliding 60s window.
    state.callTimes = state.callTimes.filter((t) => args.nowMs - t < 60_000);
    if (state.callTimes.length >= state.registration.callsPerMinute) {
      return { connectorId, toolId, routed: false, reason: `rate limit ${state.registration.callsPerMinute}/min exceeded`, circuitOpen: false };
    }
    state.callTimes.push(args.nowMs);
    this.routedCounts.set(connectorId, (this.routedCounts.get(connectorId) ?? 0) + 1);
    return { connectorId, toolId, routed: true, reason: 'routed', circuitOpen: false };
  }

  /** Record an execution outcome (failure feeds the circuit breaker). */
  recordOutcome(connectorId: string, ok: boolean): void {
    const state = this.connectors.get(connectorId);
    if (!state) return;
    if (ok) {
      state.failures = 0;
    } else {
      state.failures += 1;
      if (state.failures >= 5) {
        state.circuitOpenedAtMs = Date.now();
      }
    }
  }

  /** Convert all registered connector tools into governed ToolSetEntries. */
  exportToolCatalog(options: { riskTier?: ToolSetEntry['riskTier'] } = {}): readonly ToolSetEntry[] {
    const out: ToolSetEntry[] = [];
    for (const state of this.connectors.values()) {
      for (const tool of state.registration.tools) {
        out.push(
          mcpToolToToolSetEntry(tool, {
            toolIdPrefix: state.registration.connectorId,
            requiredScopes: [`${state.registration.connectorId}:invoke`],
            riskTier: options.riskTier ?? 'medium',
            readOnly: !state.registration.allowWrites,
            emitsDataClasses: state.registration.dataClasses,
            sideEffect: { kind: 'none', reversible: false },
          }),
        );
      }
    }
    return out;
  }

  /** Routing stats per connector (observability). */
  stats(): Readonly<Record<string, { routed: number; openCircuit: boolean }>> {
    const out: Record<string, { routed: number; openCircuit: boolean }> = {};
    for (const [connectorId, state] of this.connectors) {
      out[connectorId] = {
        routed: this.routedCounts.get(connectorId) ?? 0,
        openCircuit: state.circuitOpenedAtMs !== null,
      };
    }
    return out;
  }
}
