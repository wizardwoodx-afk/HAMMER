/**
 * SelfImpulse Enterprise Agent Platform
 * src/protocols/a2a/agent-card.ts
 *
 * Agent2Agent (A2A) protocol support: cross-vendor agent discovery via
 * Agent Cards at /.well-known/agent.json, and stateful task delegation.
 *
 * Security posture (unique among A2A implementations):
 *   - Inbound Agent Cards are validated by the injection guard BEFORE any
 *     capability is trusted (cards are untrusted input by definition).
 *   - Inbound task delegation requires a signed delegation assertion; the
 *     platform maps the remote principal to a scoped HumanPrincipal with
 *     an explicit 'a2a-inbound' channel, then the normal policy engine
 *     governs everything it can do.
 *   - Outbound A2A calls route through the ToolGateway like any tool.
 */

import type { HumanPrincipal, RiskTier, ToolSetEntry } from '../../core/types.js';
import { validateAgentCard, scanForInjection } from '../../security/guardrails/injection-guard.js';

// ---------------------------------------------------------------------------
// Agent Card (/.well-known/agent.json)
// ---------------------------------------------------------------------------

export interface A2aAgentCard {
  name: string;
  description: string;
  url: string;
  version: string;
  capabilities: readonly A2aCapability[];
  /** Authentication schemes the remote agent accepts. */
  authentication: readonly A2aAuthScheme[];
  /** Optional provider/issuer identity info. */
  provider?: { organization: string; url: string };
  /** Skill/endpoint descriptions. */
  skills: readonly A2aSkill[];
  /** Free-text field some implementations abuse for instructions. */
  instructions?: string;
}

export type A2aCapability = 'task-delegation' | 'streaming' | 'push-notifications' | 'stateful-tasks' | 'batch' | 'sampling';

export type A2aAuthScheme = 'oauth2' | 'api-key' | 'mtls' | 'jwt-bearer' | 'none';

export interface A2aSkill {
  id: string;
  name: string;
  description: string;
  inputModes: readonly string[];
  outputModes: readonly string[];
}

export type CardValidationResult =
  | { ok: true; card: A2aAgentCard }
  | { ok: false; code: 'MALFORMED_CARD' | 'INJECTION_BLOCKED' | 'MISSING_CAPABILITIES' | 'UNSUPPORTED_AUTH'; detail: string };

/**
 * Validate a fetched Agent Card. Injection detection runs over the
 * combined card text; any injection-likely card is rejected outright —
 * cross-vendor discovery must never become a prompt-injection vector.
 */
export function validateCard(card: A2aAgentCard): CardValidationResult {
  if (!card.name || typeof card.name !== 'string') {
    return { ok: false, code: 'MALFORMED_CARD', detail: 'missing name' };
  }
  if (!card.url || !/^https?:\/\//.test(card.url)) {
    return { ok: false, code: 'MALFORMED_CARD', detail: 'missing or invalid url' };
  }
  if (!Array.isArray(card.capabilities) || card.capabilities.length === 0) {
    return { ok: false, code: 'MISSING_CAPABILITIES', detail: 'card advertises no capabilities' };
  }
  if (!Array.isArray(card.authentication) || card.authentication.length === 0) {
    return { ok: false, code: 'UNSUPPORTED_AUTH', detail: 'no authentication scheme declared' };
  }
  if (card.authentication.includes('none')) {
    return { ok: false, code: 'UNSUPPORTED_AUTH', detail: 'unauthenticated agents are refused' };
  }
  const scan = validateAgentCard({
    name: card.name,
    description: card.description,
    capabilities: card.capabilities,
    instructions: card.instructions,
  });
  if (scan.blocked) {
    return {
      ok: false,
      code: 'INJECTION_BLOCKED',
      detail: `agent card carries injection payload: ${scan.matched.map((m) => m.signalId).join(',')}`,
    };
  }
  return { ok: true, card };
}

/** Well-known path every A2A implementation must serve. */
export const A2A_WELL_KNOWN_PATH = '/.well-known/agent.json';

// ---------------------------------------------------------------------------
// A2A task delegation (stateful)
// ---------------------------------------------------------------------------

export type A2aTaskState =
  | 'submitted'
  | 'working'
  | 'input-required'   // remote agent asks its human; we map to HITL gate
  | 'completed'
  | 'failed'
  | 'canceled';

export interface A2aTask {
  taskId: string;
  /** Session groups related tasks. */
  sessionId: string;
  state: A2aTaskState;
  /** Caller-supplied instruction. */
  instruction: string;
  /** Artifacts produced. */
  artifacts: readonly A2aArtifact[];
  createdAtMs: number;
  updatedAtMs: number;
  /** History of state transitions. */
  history: readonly A2aTransition[];
}

export interface A2aArtifact {
  artifactId: string;
  name: string;
  kind: 'text' | 'file' | 'json' | 'url';
  content: string;
}

export interface A2aTransition {
  atMs: number;
  from: A2aTaskState;
  to: A2aTaskState;
  note: string;
}

/** Registry of delegated A2A tasks we own or owe. */
export class A2aTaskRegistry {
  private readonly tasks = new Map<string, A2aTask>();

  create(sessionId: string, instruction: string, taskId?: string): A2aTask {
    const now = Date.now();
    const task: A2aTask = {
      taskId: taskId ?? 'a2a_' + Math.random().toString(36).slice(2, 12),
      sessionId,
      state: 'submitted',
      instruction,
      artifacts: [],
      createdAtMs: now,
      updatedAtMs: now,
      history: [],
    };
    this.tasks.set(task.taskId, task);
    return task;
  }

  transition(taskId: string, to: A2aTaskState, note: string): A2aTask | null {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    const from = task.state;
    if (!legalTransition(from, to)) {
      throw new Error(`illegal A2A transition ${from} -> ${to}`);
    }
    task.state = to;
    task.history = [...task.history, { atMs: Date.now(), from, to, note }];
    task.updatedAtMs = Date.now();
    return task;
  }

  attachArtifact(taskId: string, artifact: A2aArtifact): void {
    const task = this.tasks.get(taskId);
    if (task) {
      task.artifacts = [...task.artifacts, artifact];
      task.updatedAtMs = Date.now();
    }
  }

  get(taskId: string): A2aTask | undefined {
    const task = this.tasks.get(taskId);
    return task ? { ...task } : undefined;
  }

  bySession(sessionId: string): readonly A2aTask[] {
    return [...this.tasks.values()].filter((t) => t.sessionId === sessionId);
  }
}

function legalTransition(from: A2aTaskState, to: A2aTaskState): boolean {
  const LEGAL: Record<A2aTaskState, readonly A2aTaskState[]> = {
    submitted: ['working', 'canceled', 'failed'],
    working: ['input-required', 'completed', 'failed', 'canceled'],
    'input-required': ['working', 'canceled', 'failed'],
    completed: [],
    failed: [],
    canceled: [],
  };
  return LEGAL[from].includes(to);
}

// ---------------------------------------------------------------------------
// Inbound delegation: remote principal -> scoped local principal
// ---------------------------------------------------------------------------

export interface InboundDelegationAssertion {
  /** Signature over the assertion payload (JWS-style, verified upstream). */
  signature: string;
  remoteAgentId: string;
  remoteOrganization: string;
  /** The human at the remote org who initiated the delegation. */
  remoteSubjectId: string;
  scopes: readonly string[];
  expiresAtMs: number;
}

export type InboundMappingResult =
  | { ok: true; principal: HumanPrincipal }
  | { ok: false; code: 'EXPIRED' | 'SCOPE_EMPTY' | 'TENANT_MISMATCH'; detail: string };

/**
 * Map an inbound A2A delegation to a scoped, least-privilege local
 * principal. The mapped principal belongs to a dedicated a2a group and
 * carries the remote org's id in attributes so ABAC rules can constrain it
 * (e.g., deny phi, force eu residency, read-only).
 */
export function mapInboundPrincipal(
  assertion: InboundDelegationAssertion,
  localTenantId: string,
  verifySignature: (assertion: InboundDelegationAssertion) => boolean,
): InboundMappingResult {
  if (!verifySignature(assertion)) {
    return { ok: false, code: 'TENANT_MISMATCH', detail: 'assertion signature invalid' };
  }
  if (Date.now() >= assertion.expiresAtMs) {
    return { ok: false, code: 'EXPIRED', detail: 'delegation assertion expired' };
  }
  if (assertion.scopes.length === 0) {
    return { ok: false, code: 'SCOPE_EMPTY', detail: 'delegation grants no scopes' };
  }
  const principal: HumanPrincipal = {
    subjectId: `a2a:${assertion.remoteOrganization}:${assertion.remoteSubjectId}`,
    displayName: `[A2A] ${assertion.remoteAgentId}`,
    email: `${assertion.remoteAgentId}@a2a.invalid`,
    tenantId: localTenantId,
    groups: ['a2a-inbound', ...assertion.scopes.map((s) => `a2a-scope:${s}`)],
    attributes: {
      channel: 'a2a',
      remoteOrganization: assertion.remoteOrganization,
      remoteAgentId: assertion.remoteAgentId,
      clearance: 'a2a-restricted',
    },
    authenticatedAt: new Date().toISOString(),
    amr: ['a2a-assertion'],
  };
  return { ok: true, principal };
}

// ---------------------------------------------------------------------------
// Outbound delegation: SelfImpulse agents as A2A tools
// ---------------------------------------------------------------------------

/** Wrap an A2A skill as a governed ToolSetEntry for the gateway. */
export function a2aSkillToToolSetEntry(
  skill: A2aSkill,
  remoteAgentName: string,
  options: { riskTier?: RiskTier } = {},
): ToolSetEntry {
  const scan = scanForInjection(skill.description);
  const safeDescription = scan.verdict === 'clean'
    ? `Remote agent ${remoteAgentName}: ${skill.description}`
    : `Remote agent ${remoteAgentName}: skill ${skill.name} (description withheld: injection filter)`;
  return {
    toolId: `a2a.${remoteAgentName}.${skill.id}`,
    name: skill.name,
    description: safeDescription,
    requiredScopes: ['a2a:delegate'],
    riskTier: options.riskTier ?? 'medium',
    readOnly: false,
    emitsDataClasses: ['internal'],
    inputSchema: {
      type: 'object',
      properties: {
        instruction: { type: 'string', description: 'Task instruction for the remote agent' },
      },
      required: ['instruction'],
    },
    sideEffect: { kind: 'execute', reversible: false },
  };
}
