/**
 * Local contracts for the workflow module.
 *
 * The shared Result envelope defaults its error type to `Error`, while every
 * workflow operation carries a `DomainError` on its failure channel. The alias
 * below re-pins that default and delegates the runtime helpers to the shared
 * modules. This file also holds the row shapes and the two injected ports the
 * state machine needs: persistence and model completions. Both ports are
 * unbound until the application wires them, so an unwired engine fails loudly.
 */

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';
import type { ProviderMessage } from '../llm';

/** Result envelope whose error channel defaults to `DomainError`. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
export { domainError, Errors } from '../shared/wireErrors';
export type { DomainError, ErrorCode } from '../shared/wireErrors';

// ---------------------------------------------------------------------------
// Persisted row shapes
// ---------------------------------------------------------------------------

/** One immutable, versioned workflow definition. */
export interface WorkflowDefRow {
  readonly id: string;
  readonly slug: string;
  readonly version: number;
  readonly name: string;
  readonly description: string;
  readonly graphJson: string;
  readonly inputSchemaJson: string;
  readonly isActive: boolean;
  readonly createdAt: Date;
}

/** One run of a definition. JSON columns stay serialized at this layer. */
export interface WorkflowRunRow {
  readonly id: string;
  readonly defId: string;
  readonly status: string;
  readonly correlationKey: string | null;
  readonly inputJson: string;
  readonly outputJson: string;
  readonly currentStepId: string;
  readonly errorText: string;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly updatedAt: Date;
}

/** One attempt at one step of a run. */
export interface WorkflowStepRunRow {
  readonly id: string;
  readonly runId: string;
  readonly stepId: string;
  readonly attempt: number;
  readonly status: string;
  readonly inputJson: string;
  readonly outputJson: string;
  readonly errorText: string;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
}

/** One history event of a run. */
export interface WorkflowEventRow {
  readonly id: string;
  readonly runId: string;
  readonly kind: string;
  readonly payloadJson: string;
  readonly createdAt: Date;
}

/** A run row with its definition eagerly loaded. */
export interface WorkflowRunWithDef extends WorkflowRunRow {
  readonly def: WorkflowDefRow;
}

/** A run row with its definition, step history and event history loaded. */
export interface WorkflowRunFull extends WorkflowRunWithDef {
  readonly steps: readonly WorkflowStepRunRow[];
  readonly events: readonly WorkflowEventRow[];
}

/** Inputs whose identity and timestamps are assigned by the store. */
export type NewWorkflowDef = Pick<
  WorkflowDefRow,
  'slug' | 'version' | 'name' | 'description' | 'graphJson' | 'inputSchemaJson' | 'isActive'
>;
export type NewWorkflowRun = Pick<
  WorkflowRunRow,
  'defId' | 'status' | 'correlationKey' | 'inputJson' | 'outputJson' | 'currentStepId' | 'errorText'
>;
export type NewWorkflowStepRun = Pick<
  WorkflowStepRunRow,
  'runId' | 'stepId' | 'attempt' | 'status' | 'inputJson' | 'outputJson' | 'errorText'
>;
export type NewWorkflowEvent = Pick<WorkflowEventRow, 'runId' | 'kind' | 'payloadJson'>;

// ---------------------------------------------------------------------------
// Persistence port
// ---------------------------------------------------------------------------
// The module owns the state machine; the host owns storage. These operations
// are the exact reads and writes the lifecycle and executor need, so any
// binding (in-memory, SQLite, a remote store) can implement them without the
// workflow code knowing about the backing technology.

export interface WorkflowStore {
  findDef(slug: string, version?: number): Promise<WorkflowDefRow | null>;
  maxDefVersion(slug: string): Promise<number | null>;
  insertDef(input: NewWorkflowDef): Promise<WorkflowDefRow>;
  deactivateDefs(slug: string, exceptVersion: number): Promise<void>;
  listDefs(activeOnly: boolean): Promise<WorkflowDefRow[]>;

  insertRun(input: NewWorkflowRun): Promise<WorkflowRunRow>;
  findRun(id: string): Promise<WorkflowRunRow | null>;
  findRunWithDef(id: string): Promise<WorkflowRunWithDef | null>;
  findRunFull(id: string): Promise<WorkflowRunFull | null>;
  listRuns(filter: {
    readonly status?: string;
    readonly correlationKey?: string;
    readonly limit: number;
  }): Promise<WorkflowRunWithDef[]>;
  listRunIds(
    status: string,
    order: 'startedAtAsc' | 'updatedAtAsc',
    limit: number,
  ): Promise<string[]>;
  countLiveRuns(correlationKey: string, statuses: readonly string[]): Promise<number>;
  updateRun(id: string, patch: Partial<WorkflowRunRow>): Promise<void>;

  insertStep(input: NewWorkflowStepRun): Promise<WorkflowStepRunRow>;
  findLatestStep(runId: string, stepId: string): Promise<WorkflowStepRunRow | null>;
  listSucceededSteps(runId: string): Promise<WorkflowStepRunRow[]>;
  findSucceededStepIds(runId: string, stepIds: readonly string[]): Promise<string[]>;
  countSteps(runId: string): Promise<number>;
  updateStep(id: string, patch: Partial<WorkflowStepRunRow>): Promise<WorkflowStepRunRow>;
  settleRunningSteps(runId: string, patch: Partial<WorkflowStepRunRow>): Promise<void>;

  insertEvent(input: NewWorkflowEvent): Promise<WorkflowEventRow>;
}

// ---------------------------------------------------------------------------
// Model completion port
// ---------------------------------------------------------------------------
// llm_call steps only need these two shapes. The host supplies them from the
// routed LLM facade; graphs made of transform, fork, join and park steps need
// no binding at all.

export interface WorkflowLlmUsage {
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly model?: string;
}

export interface WorkflowLlm {
  complete(input: {
    readonly messages: readonly ProviderMessage[];
    readonly role: string;
    readonly maxTokens?: number;
    readonly temperature?: number;
  }): Promise<
    Result<{
      readonly content: string;
      readonly model: string;
      readonly usage: WorkflowLlmUsage;
    }>
  >;
  completeJson(input: {
    readonly messages: readonly ProviderMessage[];
    readonly role: string;
    readonly schemaHint: string;
    readonly maxTokens?: number;
    readonly temperature?: number;
  }): Promise<
    Result<{
      readonly content: string;
      readonly parsed: unknown;
      readonly usage: WorkflowLlmUsage;
    }>
  >;
}

// ---------------------------------------------------------------------------
// Port bindings
// ---------------------------------------------------------------------------

interface WorkflowBindings {
  __coworkWorkflowStore?: WorkflowStore;
  __coworkWorkflowLlm?: WorkflowLlm;
}

const bindings = globalThis as unknown as WorkflowBindings;

function unbound(what: 'store' | 'model client'): never {
  throw new Error(
    `workflow ${what} is not bound; call the matching set*() helper before starting a run`,
  );
}

/** Bind the persistence implementation used by every workflow operation. */
export function setWorkflowStore(store: WorkflowStore): void {
  bindings.__coworkWorkflowStore = store;
}

/** Bind the completion client used by llm_call steps. */
export function setWorkflowLlm(llm: WorkflowLlm): void {
  bindings.__coworkWorkflowLlm = llm;
}

/** Remove both bindings, leaving the module in its default unbound state. */
export function resetWorkflowPorts(): void {
  delete bindings.__coworkWorkflowStore;
  delete bindings.__coworkWorkflowLlm;
}

/** Resolve the bound store or fail with an explicit configuration error. */
export function getWorkflowStore(): WorkflowStore {
  return bindings.__coworkWorkflowStore ?? unbound('store');
}

/** Resolve the bound completion client or fail with an explicit error. */
export function getWorkflowLlm(): WorkflowLlm {
  return bindings.__coworkWorkflowLlm ?? unbound('model client');
}
