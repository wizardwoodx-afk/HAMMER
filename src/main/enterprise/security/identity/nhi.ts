/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/identity/nhi.ts
 *
 * First-class agent identity — Non-Human Identity (NHI) registry.
 *
 * Enterprise requirement implemented here:
 *   Every agent is a governed NHI in the enterprise directory —
 *   inventoried, owned, credentialed with short-lived JIT tokens (no
 *   static API keys), and revocable in O(1). This registry is the single
 *   source of truth consulted by:
 *     - the spawner (agents cannot exist unregistered)
 *     - the tool gateway (every call presents a live NHI)
 *     - shadow-agent discovery (unmanaged agents get reconciled/revoked)
 *     - the audit log (identity of every action resolves to an NHI + chain)
 */

import type { AgentIdentity, AgentLifecycleState, AgentTier } from '../../core/types.js';
import { randomBytes } from 'node:crypto';

/** Hard platform limits — tune via config, never bypass. */
export interface NhiLimits {
  /** Max spawn depth (main=0). Default 4 — deep chains are an audit smell. */
  maxDepth: number;
  /** Max live (running+paused) agents per tenant. */
  maxConcurrentAgents: number;
  /** Default credential TTL ms. */
  defaultTtlMs: number;
  /** Max total registered (incl. finished) before garbage collection. */
  maxRegisteredPerTenant: number;
}

export const DEFAULT_NHI_LIMITS: NhiLimits = {
  maxDepth: 4,
  maxConcurrentAgents: 64,
  defaultTtlMs: 15 * 60 * 1000, // 15 minutes — JIT principle
  maxRegisteredPerTenant: 10_000,
};

export interface RegisterAgentRequest {
  tier: AgentTier;
  name: string;
  role: string;
  tenantId: string;
  parentAgentId: string | null;
  ttlMs?: number;
}

export type RegistryResult =
  | { ok: true; identity: AgentIdentity }
  | { ok: false; code: 'DEPTH_EXCEEDED' | 'CONCURRENCY_EXCEEDED' | 'PARENT_UNKNOWN' | 'PARENT_NOT_ALIVE' | 'CAPACITY_EXCEEDED' | 'REVOKED' };

/** Callback used to push lifecycle transitions into the audit pipeline. */
export interface NhiAuditSink {
  recordLifecycle(identity: AgentIdentity, event: string): void;
}

/**
 * The NHI registry. All state transitions are legal-only paths; there is
 * no public setter — agents move through a validated state machine.
 *
 * Legal transitions:
 *   registered -> spawning -> running -> (paused <-> running) -> succeeded
 *   running -> failed | cancelled; any -> revoked (terminal)
 */
const LEGAL_TRANSITIONS: Readonly<Record<AgentLifecycleState, readonly AgentLifecycleState[]>> = {
  registered: ['spawning', 'running', 'revoked'],
  spawning: ['running', 'failed', 'cancelled', 'revoked'],
  running: ['paused', 'succeeded', 'failed', 'cancelled', 'revoked'],
  paused: ['running', 'cancelled', 'revoked'],
  succeeded: ['revoked'],
  failed: ['revoked'],
  cancelled: ['revoked'],
  revoked: [],
};

export class AgentIdentityRegistry {
  private readonly agents = new Map<string, AgentIdentity>();
  private readonly limits: NhiLimits;
  private readonly audit: NhiAuditSink;

  constructor(limits: Partial<NhiLimits> = {}, audit?: NhiAuditSink) {
    this.limits = { ...DEFAULT_NHI_LIMITS, ...limits };
    this.audit = audit ?? { recordLifecycle: () => undefined };
  }

  /** Register a new NHI. Depth and concurrency are enforced here. */
  register(req: RegisterAgentRequest): RegistryResult {
    let lineage: string[] = [];
    let depth = 0;

    if (req.tier === 'sub') {
      if (!req.parentAgentId) return { ok: false, code: 'PARENT_UNKNOWN' };
      const parent = this.agents.get(req.parentAgentId);
      if (!parent) return { ok: false, code: 'PARENT_UNKNOWN' };
      if (parent.status === 'revoked') return { ok: false, code: 'REVOKED' };
      if (!isAlive(parent.status)) return { ok: false, code: 'PARENT_NOT_ALIVE' };
      if (parent.tenantId !== req.tenantId) return { ok: false, code: 'PARENT_UNKNOWN' };
      depth = parent.depth + 1;
      if (depth > this.limits.maxDepth) return { ok: false, code: 'DEPTH_EXCEEDED' };
      lineage = [...parent.lineage, parent.agentId];
    } else if (req.parentAgentId) {
      // A main agent is the root; it cannot have a parent.
      return { ok: false, code: 'PARENT_UNKNOWN' };
    }

    const perTenant = this.countRegistered(req.tenantId);
    if (perTenant >= this.limits.maxRegisteredPerTenant) {
      return { ok: false, code: 'CAPACITY_EXCEEDED' };
    }
    if (req.tier === 'sub' && this.countAliveSubs(req.tenantId) >= this.limits.maxConcurrentAgents) {
      return { ok: false, code: 'CONCURRENCY_EXCEEDED' };
    }

    const identity: AgentIdentity = {
      agentId: 'nhi_' + randomBytes(10).toString('hex'),
      tier: req.tier,
      name: req.name,
      role: req.role,
      tenantId: req.tenantId,
      parentAgentId: req.parentAgentId ?? null,
      lineage,
      depth,
      createdAt: new Date().toISOString(),
      status: 'registered',
      credentialTtlMs: req.ttlMs ?? this.limits.defaultTtlMs,
      revokedAt: null,
      revocationReason: null,
    };
    this.agents.set(identity.agentId, identity);
    this.audit.recordLifecycle(identity, 'registered');
    return { ok: true, identity };
  }

  /** Enforce the lifecycle state machine. */
  transition(agentId: string, next: AgentLifecycleState, reason = ''): RegistryResult {
    const agent = this.agents.get(agentId);
    if (!agent) return { ok: false, code: 'PARENT_UNKNOWN' };
    const legal = LEGAL_TRANSITIONS[agent.status];
    if (!legal.includes(next)) {
      throw new Error(`Illegal NHI transition ${agent.status} -> ${next} for ${agentId}`);
    }
    agent.status = next;
    if (next === 'revoked') {
      agent.revokedAt = new Date().toISOString();
      agent.revocationReason = reason || 'unspecified';
    }
    this.audit.recordLifecycle(agent, next);
    return { ok: true, identity: agent };
  }

  /** Revoke an agent and (recursively) everything it spawned. */
  revokeSubtree(agentId: string, reason: string): number {
    const revoked: string[] = [];
    const stack = [agentId];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      const agent = this.agents.get(current);
      if (!agent || agent.status === 'revoked') continue;
      this.transition(current, 'revoked', reason);
      revoked.push(current);
      for (const candidate of this.agents.values()) {
        if (candidate.parentAgentId === current && candidate.status !== 'revoked') {
          stack.push(candidate.agentId);
        }
      }
    }
    return revoked.length;
  }

  /** Fetch an NHI (copy) — used by the gateway on every tool call. */
  get(agentId: string): AgentIdentity | undefined {
    const agent = this.agents.get(agentId);
    return agent ? { ...agent } : undefined;
  }

  /** Whether an NHI exists and can still act. */
  isAlive(agentId: string): boolean {
    const agent = this.agents.get(agentId);
    return !!agent && isAlive(agent.status);
  }

  /** Whether the NHI's credential TTL has elapsed. */
  isCredentialExpired(agentId: string, nowMs: number): boolean {
    const agent = this.agents.get(agentId);
    if (!agent) return true;
    const created = Date.parse(agent.createdAt);
    return nowMs - created > agent.credentialTtlMs;
  }

  /** Inventory view for shadow-agent reconciliation and SIEM export. */
  inventory(tenantId?: string): readonly AgentIdentity[] {
    const out: AgentIdentity[] = [];
    for (const a of this.agents.values()) {
      if (!tenantId || a.tenantId === tenantId) out.push({ ...a });
    }
    return out;
  }

  /** Find agents whose parent no longer exists — orphan detection. */
  findOrphans(): readonly AgentIdentity[] {
    const out: AgentIdentity[] = [];
    for (const a of this.agents.values()) {
      if (a.parentAgentId && !this.agents.has(a.parentAgentId) && isAlive(a.status)) {
        out.push({ ...a });
      }
    }
    return out;
  }

  private countRegistered(tenantId: string): number {
    let n = 0;
    for (const a of this.agents.values()) if (a.tenantId === tenantId) n += 1;
    return n;
  }

  private countAlive(tenantId: string): number {
    let n = 0;
    for (const a of this.agents.values()) {
      if (a.tenantId === tenantId && isAlive(a.status)) n += 1;
    }
    return n;
  }

  /** Alive SUB agents only (the main agent does not consume sub slots). */
  private countAliveSubs(tenantId: string): number {
    let n = 0;
    for (const a of this.agents.values()) {
      if (a.tenantId === tenantId && a.tier === 'sub' && isAlive(a.status)) n += 1;
    }
    return n;
  }
}

/** States in which an agent can still perform work. */
export function isAlive(status: AgentLifecycleState): boolean {
  return status === 'registered' || status === 'spawning' || status === 'running' || status === 'paused';
}

/** States that count as "has finished" for plan bookkeeping. */
export function isTerminal(status: AgentLifecycleState): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'revoked';
}
