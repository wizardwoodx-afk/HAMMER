// ============================================================================
// Full data export as newline-delimited JSON, one envelope per row.
// ----------------------------------------------------------------------------
// Each line carries the model name, a stable row id, the run timestamp and the
// row data. Rows are read in bounded chunks with cursor pagination, and an
// over-fetch past the caller's limit makes truncation a fact rather than a
// guess. Credential-bearing models are excluded from the exportable list.
// ============================================================================

import { Errors } from '../shared/wireErrors';
import type { Result, FindManyArgs, OpsHost } from './types';
import { err, ok, requireDataSource, requireHost } from './types';

/** Every model that carries exportable operational state. */
export type ExportModelName =
  | 'Workspace'
  | 'VfsNode'
  | 'FileBlob'
  | 'FileClassification'
  | 'Snapshot'
  | 'SnapshotEntry'
  | 'SnapshotBlob'
  | 'Run'
  | 'RunStep'
  | 'RunCheckpoint'
  | 'RunMessage'
  | 'InboxItem'
  | 'Approval'
  | 'ApprovalSignature'
  | 'AuditLedger'
  | 'EgressRule'
  | 'PinnedConstraint'
  | 'SemanticGlossary'
  | 'MemoryFact'
  | 'Artifact'
  | 'Recipe'
  | 'SkillBundle'
  | 'ChannelConfig'
  | 'ChannelPeer'
  | 'ChannelDispatch'
  | 'TerminalSession'
  | 'TerminalLine'
  | 'BrowserSession'
  | 'BrowserActionCache'
  | 'WorkspaceBudget'
  | 'LlmModel'
  | 'TelemetryEvent'
  | 'ComposioToolkit'
  | 'ComposioAction'
  | 'ComposioConnection'
  | 'ComposioExecution'
  | 'ComposioTrigger'
  | 'ComposioTriggerEvent'
  | 'CoreMemoryBlock'
  | 'ArchivalMemory'
  | 'CompactionEvent'
  | 'IdempotencyRecord'
  | 'CircuitState'
  | 'DeadLetterEntry'
  | 'SagaRun'
  | 'SagaStep'
  | 'WatchdogRecord'
  | 'PiiScanRecord'
  | 'PrivacyPolicy'
  | 'ConsentGrant'
  | 'RetentionPolicy'
  | 'Mission'
  | 'MissionTask'
  | 'MissionReflection'
  | 'SloDefinition'
  | 'AnomalyAlert'
  | 'KnowledgeDocument'
  | 'KnowledgeChunk'
  | 'EntityFact'
  | 'KnowledgeQuery'
  | 'ReasoningTrace'
  | 'WorkflowDef'
  | 'WorkflowRun'
  | 'WorkflowStepRun'
  | 'WorkflowEvent'
  | 'EvalScenario'
  | 'EvalRun'
  | 'EvalResult'
  | 'CollabBoard'
  | 'CollabMessage'
  | 'DocumentJob';

const MODEL_NAME_LIST = [
  'Workspace', 'VfsNode', 'FileBlob', 'FileClassification', 'Snapshot',
  'SnapshotEntry', 'SnapshotBlob', 'Run', 'RunStep', 'RunCheckpoint',
  'RunMessage', 'InboxItem', 'Approval', 'ApprovalSignature', 'AuditLedger',
  'EgressRule', 'PinnedConstraint', 'SemanticGlossary', 'MemoryFact',
  'Artifact', 'Recipe', 'SkillBundle', 'ChannelConfig', 'ChannelPeer',
  'ChannelDispatch', 'TerminalSession', 'TerminalLine', 'BrowserSession',
  'BrowserActionCache', 'WorkspaceBudget', 'LlmModel', 'TelemetryEvent',
  'ComposioToolkit', 'ComposioAction', 'ComposioConnection', 'ComposioExecution',
  'ComposioTrigger', 'ComposioTriggerEvent', 'CoreMemoryBlock', 'ArchivalMemory',
  'CompactionEvent', 'IdempotencyRecord', 'CircuitState', 'DeadLetterEntry',
  'SagaRun', 'SagaStep', 'WatchdogRecord', 'PiiScanRecord', 'PrivacyPolicy',
  'ConsentGrant', 'RetentionPolicy', 'Mission', 'MissionTask', 'MissionReflection',
  'SloDefinition', 'AnomalyAlert', 'KnowledgeDocument', 'KnowledgeChunk',
  'EntityFact', 'KnowledgeQuery', 'ReasoningTrace', 'WorkflowDef', 'WorkflowRun',
  'WorkflowStepRun', 'WorkflowEvent', 'EvalScenario', 'EvalRun', 'EvalResult',
  'CollabBoard', 'CollabMessage', 'DocumentJob',
] as const satisfies readonly ExportModelName[];

type AssertNever<T extends never> = T;
type AssertListCoversUnion = AssertNever<Exclude<ExportModelName, (typeof MODEL_NAME_LIST)[number]>>;
type AssertUnionCoversList = AssertNever<Exclude<(typeof MODEL_NAME_LIST)[number], ExportModelName>>;
type _ExportExhaustiveness = AssertListCoversUnion | AssertUnionCoversList;

/** The exportable model list in canonical order. */
export const EXPORT_MODEL_NAMES: readonly ExportModelName[] = MODEL_NAME_LIST;

/** Models deliberately kept out of a portable data export. */
export const EXPORT_EXCLUSIONS: ReadonlyArray<{ readonly model: 'VaultEntry' | 'PairingCode'; readonly reason: string }> = [
  {
    model: 'VaultEntry',
    reason: 'Encrypted third-party credentials. Shipping secret material widens the blast radius of a leaked export.',
  },
  {
    model: 'PairingCode',
    reason: 'Live channel-pairing credential rows. A portability artifact must not double as an auth-replay surface.',
  },
] as const;

/** One exported row: the JSONL line shape. */
export interface ExportRowEnvelope {
  readonly model: ExportModelName;
  readonly id: string;
  readonly exportedAt: string;
  readonly data: Record<string, unknown>;
}

export interface ExportModelOptions {
  /** Only rows created at/after this instant (ignored on models without createdAt). */
  readonly since?: Date;
  /** Hard cap on emitted rows; `truncated` reports whether more existed. */
  readonly limit?: number;
}

export interface ExportModelResult {
  readonly lines: number;
  readonly truncated: boolean;
  readonly payload: string;
}

export interface ExportAllOptions {
  readonly models?: ExportModelName[];
}

export interface ExportAllResult {
  readonly files: ReadonlyArray<{ readonly model: ExportModelName; readonly lines: number }>;
  readonly errors: ReadonlyArray<{ readonly model: ExportModelName; readonly message: string }>;
  readonly payload: string;
}

export interface CensusRow {
  readonly model: ExportModelName;
  /** Row count; -1 flags a model whose count query failed. */
  readonly rows: number;
}

/** Rows per findMany chunk. */
export const EXPORT_CHUNK_SIZE = 500;
/** JSONL format version carried by the export header marker. */
export const EXPORT_FORMAT_VERSION = 1;
/** Value written in place of a scrubbed column. */
export const EXPORT_REDACTED_MARKER = '[export-redacted]';

type SortDirection = 'asc' | 'desc';
type OrderSpec = ReadonlyArray<Record<string, SortDirection>>;

interface ModelPlan {
  readonly idField: 'id' | 'eventId';
  readonly cursorField: 'id' | 'seq';
  readonly hasCreatedAt: boolean;
  readonly orderBy: OrderSpec;
}

const ORDER_BY_CREATED: OrderSpec = [{ createdAt: 'asc' }, { id: 'asc' }];
const ORDER_BY_ID: OrderSpec = [{ id: 'asc' }];
const ORDER_BY_SEQ: OrderSpec = [{ seq: 'asc' }];

const PLAN_STANDARD: ModelPlan = { idField: 'id', cursorField: 'id', hasCreatedAt: true, orderBy: ORDER_BY_CREATED };
const PLAN_NO_CREATED: ModelPlan = { idField: 'id', cursorField: 'id', hasCreatedAt: false, orderBy: ORDER_BY_ID };
const PLAN_AUDIT_LEDGER: ModelPlan = {
  idField: 'eventId',
  cursorField: 'seq',
  hasCreatedAt: true,
  orderBy: ORDER_BY_SEQ,
};

/** Per-model ordering knowledge: cursor pagination requires a total order. */
export const MODEL_PLANS: Readonly<Record<ExportModelName, ModelPlan>> = {
  Workspace: PLAN_STANDARD,
  VfsNode: PLAN_STANDARD,
  FileBlob: PLAN_STANDARD,
  FileClassification: PLAN_STANDARD,
  Snapshot: PLAN_STANDARD,
  SnapshotEntry: PLAN_NO_CREATED,
  SnapshotBlob: PLAN_NO_CREATED,
  Run: PLAN_STANDARD,
  RunStep: PLAN_STANDARD,
  RunCheckpoint: PLAN_STANDARD,
  RunMessage: PLAN_STANDARD,
  InboxItem: PLAN_STANDARD,
  Approval: PLAN_STANDARD,
  ApprovalSignature: PLAN_STANDARD,
  AuditLedger: PLAN_AUDIT_LEDGER,
  EgressRule: PLAN_STANDARD,
  PinnedConstraint: PLAN_STANDARD,
  SemanticGlossary: PLAN_STANDARD,
  MemoryFact: PLAN_STANDARD,
  Artifact: PLAN_STANDARD,
  Recipe: PLAN_STANDARD,
  SkillBundle: PLAN_STANDARD,
  ChannelConfig: PLAN_STANDARD,
  ChannelPeer: PLAN_STANDARD,
  ChannelDispatch: PLAN_STANDARD,
  TerminalSession: PLAN_STANDARD,
  TerminalLine: PLAN_STANDARD,
  BrowserSession: PLAN_STANDARD,
  BrowserActionCache: PLAN_STANDARD,
  WorkspaceBudget: PLAN_NO_CREATED,
  LlmModel: PLAN_STANDARD,
  TelemetryEvent: PLAN_STANDARD,
  ComposioToolkit: PLAN_STANDARD,
  ComposioAction: PLAN_STANDARD,
  ComposioConnection: PLAN_STANDARD,
  ComposioExecution: PLAN_STANDARD,
  ComposioTrigger: PLAN_STANDARD,
  ComposioTriggerEvent: PLAN_STANDARD,
  CoreMemoryBlock: PLAN_STANDARD,
  ArchivalMemory: PLAN_STANDARD,
  CompactionEvent: PLAN_STANDARD,
  IdempotencyRecord: PLAN_STANDARD,
  CircuitState: PLAN_STANDARD,
  DeadLetterEntry: PLAN_STANDARD,
  SagaRun: PLAN_STANDARD,
  SagaStep: PLAN_STANDARD,
  WatchdogRecord: PLAN_STANDARD,
  PiiScanRecord: PLAN_STANDARD,
  PrivacyPolicy: PLAN_STANDARD,
  ConsentGrant: PLAN_STANDARD,
  RetentionPolicy: PLAN_STANDARD,
  Mission: PLAN_STANDARD,
  MissionTask: PLAN_STANDARD,
  MissionReflection: PLAN_STANDARD,
  SloDefinition: PLAN_STANDARD,
  AnomalyAlert: PLAN_STANDARD,
  KnowledgeDocument: PLAN_STANDARD,
  KnowledgeChunk: PLAN_STANDARD,
  EntityFact: PLAN_STANDARD,
  KnowledgeQuery: PLAN_STANDARD,
  ReasoningTrace: PLAN_STANDARD,
  WorkflowDef: PLAN_STANDARD,
  WorkflowRun: PLAN_STANDARD,
  WorkflowStepRun: PLAN_STANDARD,
  WorkflowEvent: PLAN_STANDARD,
  EvalScenario: PLAN_STANDARD,
  EvalRun: PLAN_STANDARD,
  EvalResult: PLAN_STANDARD,
  CollabBoard: PLAN_STANDARD,
  CollabMessage: PLAN_STANDARD,
  DocumentJob: PLAN_STANDARD,
} as const;

/** Columns scrubbed at export time, per model. */
const FIELD_SCRUB: Readonly<Partial<Record<ExportModelName, ReadonlySet<string>>>> = {
  ComposioExecution: new Set<string>(['argsJson']),
} as const;

function validateModelOptions(opts: ExportModelOptions | undefined): Result<{ since?: Date; limit?: number }> {
  if (opts === undefined) return ok({});
  if (opts.since !== undefined && !(opts.since instanceof Date)) {
    return err(Errors.invalidInput('Export option `since` must be a Date.', 'since'));
  }
  if (opts.limit !== undefined && (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 1_000_000)) {
    return err(Errors.invalidInput('Export option `limit` must be an integer between 1 and 1000000.', 'limit'));
  }
  return ok({ ...(opts.since !== undefined ? { since: opts.since } : {}), ...(opts.limit !== undefined ? { limit: opts.limit } : {}) });
}

/** JSON.stringify replacer: BigInt to decimal string, bytes to base64. */
function makeReplacer(host: OpsHost): (key: string, value: unknown) => unknown {
  return (_key: string, value: unknown): unknown => {
    if (typeof value === 'bigint') return value.toString();
    if (value instanceof Uint8Array) return host.base64Encode(value);
    return value;
  };
}

/** Apply a model's field scrub to a row before it enters an envelope. */
function prepareRow(model: ExportModelName, row: Record<string, unknown>): Record<string, unknown> {
  const scrub = FIELD_SCRUB[model];
  if (scrub === undefined) return row;
  const prepared: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    prepared[key] = scrub.has(key) ? EXPORT_REDACTED_MARKER : value;
  }
  return prepared;
}

/** Export one model as JSONL with bounded, cursor-paginated reads. */
async function runExportModel(
  model: ExportModelName,
  opts: { since?: Date; limit?: number },
): Promise<Result<ExportModelResult>> {
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) return sourceResult;
  const hostResult = requireHost();
  if (!hostResult.ok) return hostResult;
  const source = sourceResult.value;
  const plan = MODEL_PLANS[model];
  const scrub = FIELD_SCRUB[model];
  const replacer = makeReplacer(hostResult.value);

  const where: Record<string, unknown> =
    opts.since !== undefined && plan.hasCreatedAt ? { createdAt: { gte: opts.since } } : {};
  let remaining = opts.limit ?? Number.POSITIVE_INFINITY;
  const lines: string[] = [];
  const exportedAt = new Date(hostResult.value.now()).toISOString();
  let truncated = false;
  let cursor: Record<string, unknown> | undefined;

  try {
    for (;;) {
      if (remaining <= 0) break;
      const take = Math.min(EXPORT_CHUNK_SIZE, remaining + 1);
      const args: FindManyArgs = {
        ...(Object.keys(where).length > 0 ? { where } : {}),
        orderBy: plan.orderBy,
        take,
        ...(cursor !== undefined ? { cursor, skip: 1 } : {}),
      };
      const rows = await source.findMany(model, args);
      if (rows.length === 0) break;

      if (rows.length > remaining) {
        rows.length = Math.floor(remaining);
        truncated = true;
      }
      for (const row of rows) {
        const idValue = row[plan.idField];
        if (typeof idValue !== 'string' || idValue.length === 0) {
          return err(
            Errors.internal(`Row of '${model}' is missing its '${plan.idField}' key; refusing to export a broken row.`),
          );
        }
        const envelope: ExportRowEnvelope = {
          model,
          id: idValue,
          exportedAt,
          data: scrub === undefined ? row : prepareRow(model, row),
        };
        lines.push(JSON.stringify(envelope, replacer));
      }
      remaining -= rows.length;

      if (truncated) break;
      if (rows.length < take) break;

      const last = rows[rows.length - 1];
      if (last === undefined) break;
      const cursorValue = last[plan.cursorField];
      if (plan.cursorField === 'seq') {
        if (typeof cursorValue !== 'number') {
          return err(Errors.internal("AuditLedger row is missing its numeric 'seq' cursor value."));
        }
        cursor = { seq: cursorValue };
      } else {
        if (typeof cursorValue !== 'string') {
          return err(Errors.internal(`Row of '${model}' is missing its 'id' cursor value.`));
        }
        cursor = { id: cursorValue };
      }
    }
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    return err(Errors.internal(`exportModel('${model}') failed: ${message}`));
  }

  return ok({ lines: lines.length, truncated, payload: lines.join('\n') + (lines.length > 0 ? '\n' : '') });
}

export const exporter = {
  /** Export one model as a JSONL payload. */
  async exportModel(model: ExportModelName, opts?: ExportModelOptions): Promise<Result<ExportModelResult>> {
    const parsed = validateModelOptions(opts);
    if (!parsed.ok) return parsed;
    if (!(EXPORT_MODEL_NAMES as readonly string[]).includes(model)) {
      return err(Errors.invalidInput(`'${model}' is not an exportable model.`, 'model'));
    }
    return runExportModel(model, parsed.value);
  },

  /** Export requested models into one concatenated JSONL payload with markers. */
  async exportAll(opts?: ExportAllOptions): Promise<Result<ExportAllResult>> {
    const hostResult = requireHost();
    if (!hostResult.ok) return hostResult;
    if (opts?.models !== undefined && (!Array.isArray(opts.models) || opts.models.some((m) => typeof m !== 'string'))) {
      return err(Errors.invalidInput('Export options rejected: models must be an array of model names.', 'models'));
    }
    const models = opts?.models ?? [...EXPORT_MODEL_NAMES];
    const generatedAt = new Date(hostResult.value.now()).toISOString();
    const parts: string[] = [
      JSON.stringify({
        marker: 'export',
        format: EXPORT_FORMAT_VERSION,
        generatedAt,
        modelCount: models.length,
        exclusions: EXPORT_EXCLUSIONS.map((entry) => entry.model),
      }),
    ];
    const files: Array<{ model: ExportModelName; lines: number }> = [];
    const errors: Array<{ model: ExportModelName; message: string }> = [];
    let totalLines = 0;

    for (const model of models) {
      parts.push(JSON.stringify({ marker: 'section', model }));
      const result = await runExportModel(model, {});
      if (result.ok) {
        if (result.value.payload.length > 0) parts.push(result.value.payload.trimEnd());
        parts.push(JSON.stringify({ marker: 'section_end', model, lines: result.value.lines }));
        files.push({ model, lines: result.value.lines });
        totalLines += result.value.lines;
      } else {
        parts.push(
          JSON.stringify({
            marker: 'section_error',
            model,
            code: result.error.code,
            message: result.error.message,
          }),
        );
        errors.push({ model, message: result.error.message });
      }
    }
    parts.push(JSON.stringify({ marker: 'export_end', totalLines, generatedAt }));
    return ok({ files, errors, payload: parts.join('\n') + '\n' });
  },

  /** Per-model row counts over the exportable model list. */
  async census(models?: readonly ExportModelName[]): Promise<Result<CensusRow[]>> {
    const sourceResult = requireDataSource();
    if (!sourceResult.ok) return sourceResult;
    const source = sourceResult.value;
    const targets = models ?? [...EXPORT_MODEL_NAMES];
    const out: CensusRow[] = [];
    const BATCH = 8;
    for (let i = 0; i < targets.length; i += BATCH) {
      const slice = targets.slice(i, i + BATCH);
      const counts = await Promise.all(
        slice.map(async (model): Promise<CensusRow> => {
          try {
            return { model, rows: await source.count(model) };
          } catch {
            return { model, rows: -1 };
          }
        }),
      );
      out.push(...counts);
    }
    return ok(out);
  },
} as const;
