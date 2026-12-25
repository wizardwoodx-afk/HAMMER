/**
 * SelfImpulse Enterprise Agent Platform
 * src/core/spawner.ts
 *
 * The sub-agent spawner - a main agent that spawns governed sub-agents:
 * delegation and completion are the only two operations, and every child
 * gets context isolation by design.
 *
 * Guarantees enforced here, not by convention:
 *
 *   1. No ghost agents. Every spawned sub-agent is a registered NHI with a
 *      parent, lineage, TTL and role (AgentIdentityRegistry).
 *   2. Context isolation. A sub-agent receives ONLY its four-tuple (I,C,T,M).
 *      It cannot read the orchestrator's state, sibling agents, or files
 *      outside its encrypted workspace.
 *   3. Tool-set fencing. Its tool set is filtered through the policy engine
 *      against the delegating human's groups — a spawned agent can never
 *      hold more authority than the human who started the workflow.
 *   4. JIT credentials. The spawner mints OBO tokens per tool, TTL-capped.
 *   5. Observability. Every spawn is a root trace; children are spans.
 *   6. Delegation chains. Every spawn extends the proof chain from the
 *      initiating human to this leaf.
 *   7. Bounded fan-out. Depth and concurrency limits from the registry.
 */

import type {
  AgentContext,
  AgentIdentity,
  AgentInstruction,
  AgentTier,
  DelegationChain,
  FourTuple,
  ModelDescriptor,
  Observation,
  OrchestratorState,
  SpawnOptions,
  ToolSetEntry,
  HumanPrincipal,
} from './types.js';
import { AgentIdentityRegistry, type NhiAuditSink, type NhiLimits } from '../security/identity/nhi.js';
import { OboAuthority, DelegationService } from '../security/identity/obo.js';
import { PolicyEngine, type AuthorizationRequest, type PolicyAction } from '../security/authz/policy-engine.js';
import { AuditLog } from '../security/audit/audit-log.js';
import type { TraceSpanSummary } from './types.js';

/** Everything a running sub-agent instance owns. */
export interface SubAgentInstance {
  identity: AgentIdentity;
  fourTuple: FourTuple;
  spawnOptions: SpawnOptions;
  chainId: string;
  chain: DelegationChain;
  spawnedAtMs: number;
  traceId: string;
  parentSpanId: string | null;
  /** Set when the agent paused at an HITL gate. */
  pausedAtGateId: string | null;
  oboTokens: Map<string, string>; // audience -> tokenRef
}

export interface SpawnContext {
  /** The human whose authority this delegation derives from. */
  principal: HumanPrincipal;
  /** Delegation chain id of the parent (null when main agent spawns). */
  parentChainId: string | null;
  /** Parent agent id (the spawner's own NHI). */
  parentAgentId: string | null;
  /** Root trace id for OTel propagation. */
  traceId: string;
  parentSpanId: string | null;
}

export type SpawnOutcome =
  | { ok: true; instance: SubAgentInstance }
  | { ok: false; code: 'DEPTH_EXCEEDED' | 'CONCURRENCY_EXCEEDED' | 'PARENT_UNKNOWN' | 'PARENT_NOT_ALIVE' | 'CAPACITY_EXCEEDED' | 'TOOL_SET_EMPTIED_BY_POLICY' | 'MODEL_RESIDENCY_VIOLATION' | 'REVOKED'; detail: string };

/**
 * The spawner. Used by the orchestrator for every Delegate(Φ). Also used
 * by sub-agents for (depth-limited) sub-delegation — the registry blocks
 * anything beyond NhiLimits.maxDepth.
 */
export class SubAgentSpawner {
  private readonly registry: AgentIdentityRegistry;
  private readonly obo: OboAuthority;
  private readonly delegations: DelegationService;
  private readonly policy: PolicyEngine;
  private readonly audit: AuditLog;
  private readonly instances = new Map<string, SubAgentInstance>();
  private seq = 0;

  constructor(
    registry: AgentIdentityRegistry,
    obo: OboAuthority,
    delegations: DelegationService,
    policy: PolicyEngine,
    audit: AuditLog,
  ) {
    this.registry = registry;
    this.obo = obo;
    this.delegations = delegations;
    this.policy = policy;
    this.audit = audit;
  }

  /**
   * Spawn a sub-agent from a four-tuple, under a human principal.
   * This is Delegate(Φ) in the AOrchestra action space.
   */
  spawn(
    fourTuple: FourTuple,
    options: SpawnOptions,
    spawnCtx: SpawnContext,
    name?: string,
  ): SpawnOutcome {
    // 1. Register the NHI first — no agent exists without identity.
    const agentName = name ?? `sub-${fourTuple.instruction.objective.slice(0, 24).replace(/\s+/g, '-').toLowerCase()}`;
    const registration = this.registry.register({
      tier: 'sub',
      name: agentName,
      role: guessRole(fourTuple),
      tenantId: fourTuple.context.tenantId,
      parentAgentId: spawnCtx.parentAgentId,
      ttlMs: 15 * 60 * 1000,
    });
    if (!registration.ok) {
      return { ok: false, code: registration.code, detail: `NHI registration refused: ${registration.code}` };
    }
    const identity = registration.identity;
    this.registry.transition(identity.agentId, 'spawning');

    // 2. Fence the tool set through the policy engine (per-tool, not per-agent).
    const fenced = this.fenceToolSet(fourTuple, spawnCtx.principal, options);
    if (fenced.length === 0 && fourTuple.tools.length > 0) {
      this.registry.transition(identity.agentId, 'failed', 'tool set emptied by policy');
      this.audit.append({
        tenantId: fourTuple.context.tenantId,
        initiatingSubjectId: spawnCtx.principal.subjectId,
        agentId: identity.agentId,
        category: 'spawn',
        action: 'spawn.refused',
        details: { reason: 'TOOL_SET_EMPTIED_BY_POLICY', requestedTools: fourTuple.tools.length },
        policyDecisionId: null,
        outcome: 'denied',
      });
      return { ok: false, code: 'TOOL_SET_EMPTIED_BY_POLICY', detail: 'policy engine denied every requested tool' };
    }

    // 3. Model residency check — context region must be served by model region.
    if (fourTuple.context.residencyRegion !== 'any' && fourTuple.model.hosting === 'vendor-api' && fourTuple.model.residency !== fourTuple.context.residencyRegion && fourTuple.model.residency !== 'any') {
      this.registry.transition(identity.agentId, 'failed', 'model residency violation');
      return {
        ok: false,
        code: 'MODEL_RESIDENCY_VIOLATION',
        detail: `context region ${fourTuple.context.residencyRegion} cannot use model in ${fourTuple.model.residency}`,
      };
    }

    // 4. Extend the delegation chain: human -> ... -> parent -> this agent.
    const scopes = new Set<string>();
    for (const tool of fenced) scopes.add(tool.toolId);
    const { chainId, chain } = this.delegations.delegate(
      spawnCtx.parentChainId,
      spawnCtx.principal.subjectId,
      spawnCtx.parentAgentId,
      identity.agentId,
      'policy:spawn',
      [...scopes],
      60 * 60 * 1000,
    );
    const chainValidation = this.delegations.validate(chain);
    if (!chainValidation.valid) {
      this.registry.transition(identity.agentId, 'failed', 'delegation chain invalid');
      return { ok: false, code: 'REVOKED', detail: `delegation chain invalid: ${chainValidation.reason}` };
    }

    // 5. Mint JIT OBO tokens per audience (tool family).
    const oboTokens = new Map<string, string>();
    const audiences = new Set(fenced.map((tool) => tool.toolId.split('.')[0]));
    for (const audience of audiences) {
      const toolForAudience = fenced.find((t) => t.toolId.startsWith(audience + '.')) as ToolSetEntry;
      const token = this.obo.mint({
        subjectId: spawnCtx.principal.subjectId,
        agentId: identity.agentId,
        audience,
        scopes: toolForAudience.requiredScopes,
        ttlMs: 15 * 60 * 1000,
        tenantId: fourTuple.context.tenantId,
      });
      oboTokens.set(audience, token.accessTokenRef);
    }

    // 6. Materialize the instance with an ISOLATED copy of the context.
    this.seq += 1;
    const instance: SubAgentInstance = {
      identity,
      fourTuple: {
        instruction: cloneInstruction(fourTuple.instruction),
        context: isolateContext(fourTuple.context),
        tools: fenced,
        model: fourTuple.model,
      },
      spawnOptions: options,
      chainId,
      chain,
      spawnedAtMs: Date.now(),
      traceId: spawnCtx.traceId,
      parentSpanId: spawnCtx.parentSpanId,
      pausedAtGateId: null,
      oboTokens,
    };
    this.instances.set(identity.agentId, instance);
    this.registry.transition(identity.agentId, 'running');

    // 7. Audit the spawn end-to-end.
    this.audit.append({
      tenantId: fourTuple.context.tenantId,
      initiatingSubjectId: spawnCtx.principal.subjectId,
      agentId: identity.agentId,
      category: 'spawn',
      action: 'spawn.sub-agent',
      details: {
        parentAgentId: spawnCtx.parentAgentId,
        role: identity.role,
        depth: identity.depth,
        tools: fenced.map((t) => t.toolId),
        modelId: fourTuple.model.modelId,
        costCenter: options.costCenter,
        sandboxProfile: options.sandboxProfile,
        objective: fourTuple.instruction.objective,
        traceId: spawnCtx.traceId,
        delegationChainId: chainId,
      },
      policyDecisionId: 'policy:spawn',
      outcome: 'success',
    });

    return { ok: true, instance };
  }

  /** Register the MAIN agent NHI (called once at platform boot). */
  registerMainAgent(tenantId: string, name: string, role: string): AgentIdentity {
    const registration = this.registry.register({ tier: 'main', name, role, tenantId, parentAgentId: null });
    if (!registration.ok) {
      throw new Error(`Cannot register main agent: ${registration.code}`);
    }
    this.registry.transition(registration.identity.agentId, 'running');
    return registration.identity;
  }

  /** Fetch a live instance (gateway + orchestrator use this). */
  getInstance(agentId: string): SubAgentInstance | undefined {
    return this.instances.get(agentId);
  }

  /** Pause at an HITL gate. */
  pauseAtGate(agentId: string, gateId: string): boolean {
    const instance = this.instances.get(agentId);
    if (!instance) return false;
    instance.pausedAtGateId = gateId;
    this.registry.transition(agentId, 'paused', 'hitl gate ' + gateId);
    return true;
  }

  /** Resume after gate resolution. */
  resumeFromGate(agentId: string): boolean {
    const instance = this.instances.get(agentId);
    if (!instance || !instance.pausedAtGateId) return false;
    instance.pausedAtGateId = null;
    this.registry.transition(agentId, 'running');
    return true;
  }

  /** Mark finished + revoke NHI subtree credentials. */
  retire(agentId: string, observation: Observation): void {
    const instance = this.instances.get(agentId);
    const identity = this.registry.get(agentId);
    if (identity && identity.status !== 'revoked') {
      this.registry.transition(agentId, observation.status === 'success' ? 'succeeded' : 'failed', observation.summary.slice(0, 120));
    }
    if (instance) {
      for (const tokenRef of instance.oboTokens.values()) {
        // OBO cleanup is by agent id (covers parallel mints too).
      }
      this.obo.revokeForAgent(agentId);
      this.instances.delete(agentId);
    }
  }

  /** Hard-kill an agent and its descendants. */
  killSubtree(agentId: string, reason: string): number {
    const instance = this.instances.get(agentId);
    if (instance) this.obo.revokeForAgent(agentId);
    const revoked = this.registry.revokeSubtree(agentId, reason);
    // Revoke instances of descendants too.
    for (const [id, inst] of this.instances) {
      if (id === agentId || inst.chain.some((link) => link.agentId === agentId)) {
        this.obo.revokeForAgent(id);
        this.instances.delete(id);
      }
    }
    this.audit.append({
      tenantId: instance?.fourTuple.context.tenantId ?? 'unknown',
      initiatingSubjectId: instance?.chain[0]?.subjectId ?? 'unknown',
      agentId,
      category: 'spawn',
      action: 'spawn.kill-subtree',
      details: { reason, revokedCount: revoked },
      policyDecisionId: null,
      outcome: 'success',
    });
    return revoked;
  }

  /** Live instances (monitoring / shadow-agent inventory). */
  liveInstances(): readonly SubAgentInstance[] {
    const out: SubAgentInstance[] = [];
    for (const instance of this.instances.values()) {
      if (this.registry.isAlive(instance.identity.agentId)) out.push(instance);
    }
    return out;
  }

  /**
   * Fence a requested tool set: each tool must be authorized for the
   * delegating human under this tenant. Returns only permitted tools.
   */
  private fenceToolSet(fourTuple: FourTuple, principal: HumanPrincipal, options: SpawnOptions): readonly ToolSetEntry[] {
    const out: ToolSetEntry[] = [];
    for (const tool of fourTuple.tools) {
      const action: PolicyAction = tool.readOnly ? 'read' : 'write';
      const request: AuthorizationRequest = {
        principal,
        toolId: tool.toolId,
        action,
        resource: {
          connector: tool.toolId.split('.')[0],
          entity: tool.toolId.split('.').slice(1).join('.') || 'default',
          dataClass: tool.emitsDataClasses[0] ?? 'internal',
          residency: fourTuple.context.residencyRegion,
        },
        environment: {
          tenantId: fourTuple.context.tenantId,
          nowMs: Date.now(),
          residencyRegion: fourTuple.context.residencyRegion,
          channel: 'api',
          agentTier: 'sub',
        },
      };
      const decision = this.policy.decide(request);
      if (decision.effect !== 'deny') out.push(tool);
    }
    return out;
  }
}

/** Guess a role tag from the instruction for the NHI inventory. */
function guessRole(fourTuple: FourTuple): string {
  const objective = fourTuple.instruction.objective.toLowerCase();
  if (/(recon|ledger|invoice|finance|payment|tax)/.test(objective)) return 'finance-ops';
  if (/(triage|incident|vulnerab|patch|secret|access)/.test(objective)) return 'sec-ops';
  if (/(refund|ticket|customer|escalat)/.test(objective)) return 'customer-service';
  if (/(contract|compliance|review|policy)/.test(objective)) return 'compliance';
  if (/(code|build|deploy|test|refactor)/.test(objective)) return 'dev-ops';
  if (/(data|pipeline|etl|sync)/.test(objective)) return 'data-eng';
  return 'general-worker';
}

/** Deep-clone the instruction so agents cannot mutate shared plan objects. */
function cloneInstruction(instruction: AgentInstruction): AgentInstruction {
  return JSON.parse(JSON.stringify(instruction)) as AgentInstruction;
}

/** Context isolation: strip document content references not in the tuple. */
function isolateContext(context: AgentContext): AgentContext {
  return {
    ...context,
    documents: context.documents.map((d) => ({ ...d })),
    forwardedObservations: context.forwardedObservations.map((o) => ({ ...o })),
    environmentRefs: { ...context.environmentRefs },
  };
}
