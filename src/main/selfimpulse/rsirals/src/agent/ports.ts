/**
 * Agent-level ports and shared types for the single RSIRALS agent.
 * The agent assembles L1–L4 + safety + infra behind these interfaces so the
 * run loop (agent-core.ts) and the recursive improvement controller
 * (improvement-loop.ts, arXiv:2607.13104 "what/when/how" policy) stay
 * testable without the full stack.
 */

import type { SafetyGateDecision } from '../safety/safety-engine.js';

/** Kind of an improvement cycle routed through the controller. */
export type LayerKind = 'l1' | 'l2' | 'l3' | 'l4';

/** A task submitted to the agent run loop. */
export interface AgentTaskInput {
  /** Task-type tag used by L1 retrieval/curriculum (e.g. 'code-gen'). */
  readonly taskType: string;
  /** Natural-language task prompt. */
  readonly input: string;
  /** Optional expected answer for verifiable tasks. */
  readonly expected?: string;
  /** Optional free metadata (source dataset, priority, benchmark id...). */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** Stable id for queueing/resumability; generated when omitted. */
  readonly taskId?: string;
}

/** Result of one agent run-loop execution. */
export interface AgentTaskResult {
  readonly taskId: string;
  readonly traceId: string;
  readonly episodeId: string;
  readonly answer: string;
  readonly outcome: 'success' | 'failure' | 'partial';
  /** Tool executions performed (name → ok/error). */
  readonly toolCalls: Array<{ name: string; ok: boolean; detail?: string }>;
  /** Skill ids whose guidance pack content was injected into the prompt. */
  readonly skillsUsed: ReadonlyArray<{ skillId: string; applied: boolean }>;
  /** L1 post-episode processing summary. */
  readonly l1: {
    reflectionId: string | null;
    verdict: string | null;
    lessons: number;
    skillsCreated: number;
    skillsUpdated: number;
  };
  readonly durationMs: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
}

/** Typed agent event catalog (flows over the core EventBus + RunController stream). */
export interface AgentEventMap {
  'agent.task.started': { taskId: string; traceId: string; taskType: string };
  'agent.task.completed': AgentTaskResult;
  'agent.task.failed': { taskId: string; error: string };
  'agent.tool.denied': { taskId: string; tool: string; verdict: string };
  'agent.skills.retrieved': { taskId: string; skillIds: string[] };
  'agent.improvement.started': { cycle: number; layer: LayerKind; reason: string };
  'agent.improvement.completed': {
    cycle: number;
    layer: LayerKind;
    accepted: boolean;
    tokens: number;
    detail: string;
    gate?: { verdict: string; stage: string };
  };
  'agent.evolution.variant': { variantId: string; status: string; compositeScore: number };
}

export type AgentEventName = keyof AgentEventMap;

/** One improvement-cycle decision, implementing the survey's what/when/how policy. */
export interface ImprovementDecision {
  readonly cycle: number;
  readonly layer: LayerKind | 'none';
  /** What to improve (artifact under focus). */
  readonly what: string;
  /** Why now — signal names that triggered the choice. */
  readonly when: readonly string[];
  /** How the layer will run (bounded scope). */
  readonly how: string;
  readonly score: number;
}

/** Result record of one executed improvement cycle. */
export interface CycleResult {
  readonly cycle: number;
  readonly layer: LayerKind;
  readonly decision: ImprovementDecision;
  readonly accepted: boolean;
  /** Layer-specific artifact ids (skill ids, export manifests, variant ids). */
  readonly artifacts: string[];
  readonly tokensUsed: number;
  readonly durationMs: number;
  readonly gate: SafetyGateDecision | null;
  readonly detail: string;
}

/** Signals the controller observes to decide the next layer (survey §5). */
export interface ImprovementSignals {
  episodesSinceLastL1: number;
  failureStreak: number;
  skillsCreatedSinceL2: number;
  pendingL2Exports: number;
  pendingL3Exports: number;
  iterationsSinceLastL4: number;
  tokensRemaining: number;
  stagnationCount: number;
}

/** A bound layer runner: executes one bounded improvement cycle. */
export interface LayerRunner {
  readonly layer: LayerKind;
  /** Estimated cost guard before scheduling (tokens). */
  estimateTokens(signals: ImprovementSignals): number;
  run(signals: ImprovementSignals, signal?: AbortSignal): Promise<{
    accepted: boolean;
    artifacts: string[];
    tokensUsed: number;
    detail: string;
  }>;
}

/** Event emitter contract the agent uses (core EventBus subset, void-returning). */
export interface AgentBus {
  publish(topic: string, payload: unknown): void;
  subscribe(topic: string, handler: (envelope: unknown) => void): { unsubscribe(): void };
}
