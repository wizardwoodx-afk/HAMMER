/**
 * Shared vocabulary for the reasoning strategies.
 *
 * The shared Result envelope defaults its error type to `Error`; reasoning
 * operations carry a domain error on every failure channel, so the alias below
 * re-pins that default while delegating the runtime helpers to the shared
 * module. The trace and outcome types live here so every strategy composes the
 * same shape without reaching into storage.
 */

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';
import type { ReasoningStrategy } from '../shared/domainConstants';
import { err, ok } from '../shared/result';
import { domainError, Errors } from '../shared/wireErrors';

export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok };
export type { Err, Ok } from '../shared/result';
export { domainError, Errors };
export type { DomainError, ErrorCode } from '../shared/wireErrors';

/** One chain-of-thought step, exactly as recorded in a trace. */
export type CotStep = {
  readonly step: number;
  readonly thought: string;
  readonly action: 'continue' | 'conclude';
  readonly conclusion: string | null;
};

/** Strategy-agnostic trace record stored as JSON. */
export type TraceRecord = Readonly<Record<string, unknown>>;

/** The uniform result of every reasoning strategy. */
export interface ReasoningOutcome {
  readonly conclusion: string;
  readonly confidence: number;
  readonly strategy: ReasoningStrategy;
  readonly trace: ReadonlyArray<TraceRecord>;
  readonly tokensUsed: number;
  readonly durationMs: number;
  readonly traceId: string | null;
}

/** Input accepted by the chain-of-thought engine. */
export interface CotSolveInput {
  readonly question: string;
  readonly workspaceId?: string;
  readonly runId?: string;
  readonly maxSteps?: number;
  readonly promptVariant?: number;
}

/** Minimal local contract for the chain-of-thought strategy. */
export interface CotEngine {
  solve(input: CotSolveInput): Promise<Result<ReasoningOutcome>>;
}

/** Input to the trace recorder. */
export interface PersistTraceInput {
  readonly strategy: ReasoningStrategy;
  readonly question: string;
  readonly trace: ReadonlyArray<TraceRecord>;
  readonly conclusion: string;
  readonly confidence: number;
  readonly tokensUsed: number;
  readonly durationMs: number;
  readonly workspaceId?: string;
  readonly runId?: string;
}

/**
 * Trace recording is intentionally inert here: these strategies are pure and
 * keep their trace on the returned outcome instead of writing to storage.
 */
export async function persistReasoningTrace(_input: PersistTraceInput): Promise<Result<string>> {
  return ok('unpersisted');
}
