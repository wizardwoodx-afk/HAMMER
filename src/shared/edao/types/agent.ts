/**
 * shared/types/agent.ts — Dynamic agent creation contracts (capability 1).
 *
 * The creation plane turns declarative `AgentTemplate`s into instantiable
 * `AgentSpec`s and then into live `AgentInstance`s. A template is the
 * reusable blueprint; a spec is a compiled, validated template with
 * concrete overrides; an instance is a running ephemeral worker whose
 * whole life is governed by the lifecycle plane.
 */

import type { Iso8601, PrefixedId } from './ids';

/** LLM provider preference. `auto` = platform default ordering. */
export type LlmProviderKind = 'echo' | 'anthropic' | 'openai' | 'google' | 'mistral' | 'auto';

/** Model selection attached to a template. */
export interface ModelPreference {
  readonly provider: LlmProviderKind;
  readonly model: string | null;
  readonly temperature: number;
  readonly maxTokens: number;
}

/** A named tool permission: allow or deny a tool, optionally argument-scoped. */
export interface ToolPermissionRule {
  readonly toolId: string;
  readonly effect: 'allow' | 'deny';
  readonly condition: string | null;
}

/** Resource quotas granted to an instance at creation. */
export interface ResourceQuota {
  readonly maxLifetimeMs: number;
  readonly maxIdleMs: number;
  readonly maxConcurrentTools: number;
  readonly maxRuns: number;
  readonly maxStepsPerRun: number;
  readonly tokenBudget: number;
  readonly costBudget: number;
}

/** Spawning rights attached to a template (recursive plane reads these). */
export interface SpawnPolicy {
  readonly canSpawn: boolean;
  readonly allowedChildTemplateIds: readonly string[] | 'any';
  readonly maxFanout: number;
  readonly maxDescendants: number;
  readonly childBudgetShare: number;
  readonly childrenCanSpawn: boolean;
}

/** Where a template may run / how it is scheduled. */
export type PlacementClass = 'inline' | 'pooled' | 'dedicated' | 'batch';

/** Scheduling hints consumed by the orchestrator. */
export interface SchedulingProfile {
  readonly placement: PlacementClass;
  readonly priorityBand: 'P0' | 'P1' | 'P2' | 'P3';
  readonly poolId: string | null;
  readonly maxConcurrentInstances: number;
}

/** One declarative agent blueprint. */
export interface AgentTemplate {
  readonly templateId: PrefixedId;
  readonly slug: string;
  readonly version: number;
  readonly title: string;
  readonly description: string;
  readonly role: string;
  readonly systemPrompt: string;
  readonly model: ModelPreference;
  readonly toolRules: readonly ToolPermissionRule[];
  readonly advertisedTools: readonly string[];
  readonly quotas: ResourceQuota;
  readonly spawnPolicy: SpawnPolicy;
  readonly scheduling: SchedulingProfile;
  readonly tags: readonly string[];
  readonly lifecyclePolicy: string;
  readonly createdAt: Iso8601;
  readonly authoredBy: string;
  readonly supersededBy: number | null;
}

/** A compile-time override of a template — the "dynamic" in dynamic creation. */
export interface TemplateOverride {
  readonly path: string;
  readonly value: string | number | boolean | null;
}

/** Result of compiling template + overrides into an executable spec. */
export interface AgentSpec {
  readonly specId: PrefixedId;
  readonly templateId: PrefixedId;
  readonly templateSlug: string;
  readonly templateVersion: number;
  readonly overrides: readonly TemplateOverride[];
  readonly resolved: {
    readonly systemPrompt: string;
    readonly model: ModelPreference;
    readonly toolRules: readonly ToolPermissionRule[];
    readonly advertisedTools: readonly string[];
    readonly quotas: ResourceQuota;
    readonly spawnPolicy: SpawnPolicy;
    readonly scheduling: SchedulingProfile;
    readonly lifecyclePolicy: string;
  };
  readonly promptVars: Readonly<Record<string, string>>;
  readonly compiledAt: Iso8601;
  readonly compileWarnings: readonly string[];
}

/** Compile failure with a structured reason. */
export interface CompileRejection {
  readonly ok: false;
  readonly errors: readonly SpecError[];
}

export interface SpecError {
  readonly path: string;
  readonly message: string;
  readonly code: 'unknown_path' | 'type_mismatch' | 'constraint_violation' | 'missing_placeholder' | 'unresolved_var' | 'invalid_rule';
}

/** Compile success discriminator (see {@link AgentSpec}). */
export interface CompileSuccess {
  readonly ok: true;
  readonly spec: AgentSpec;
}

/** Result of spec compilation — union in, typed out. */
export type CompileResult = CompileSuccess | CompileRejection;

/** Registry entry for the template catalog. */
export interface TemplateRegistryEntry {
  readonly template: AgentTemplate;
  readonly versions: readonly number[];
  readonly deprecated: boolean;
  readonly instantiationCount: number;
  readonly lastInstantiatedAt: Iso8601 | null;
}

/** Why an archetype family exists — used by the built-in library docs. */
export interface AgentArchetype {
  readonly archetypeId: string;
  readonly name: string;
  readonly description: string;
  readonly slugs: readonly string[];
  readonly guidance: string;
}

/** The live, ephemeral worker. */
export interface AgentInstance {
  readonly agentId: PrefixedId;
  readonly spec: AgentSpec;
  readonly displayName: string;
  readonly createdAt: Iso8601;
  readonly ancestry: AgentAncestry;
  readonly budgetGrantId: PrefixedId | null;
  readonly lifecycleState: string;
  readonly lastActiveAt: Iso8601;
  readonly counters: AgentCounters;
  readonly notes: readonly string[];
}

/** Ancestry chain for recursive spawn trees. */
export interface AgentAncestry {
  readonly parentId: PrefixedId | null;
  readonly rootId: PrefixedId;
  readonly depth: number;
  readonly chain: readonly PrefixedId[];
  readonly spawnRequestId: PrefixedId | null;
}

/** Runtime counters published per instance. */
export interface AgentCounters {
  readonly runs: number;
  readonly steps: number;
  readonly toolCalls: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly costSpent: number;
  readonly childrenSpawned: number;
  readonly checkpoints: number;
  readonly errors: number;
}
