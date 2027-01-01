/**
 * SelfImpulse OS — schemas/zod
 *
 * Zod validation layer for every platform entity declared in
 * `schemas/shared.ts` (the type contract file — never redefined here, only
 * implemented). Also owns the shared validation primitives reused by the
 * space-specific schema modules (`home.ts`, `desk.ts`) and the fixture layer:
 *
 *   - `zIso` / `zDateDay` / `zTime` — the three timestamp granularities in
 *     the data model (instant, calendar day, wall-clock time of day),
 *   - `zId` — non-empty identifier,
 *   - `zContentEnc` — non-empty sealed-envelope placeholder,
 *   - `zConfidence` — the 0..1 score used across memories and research,
 *   - `zCron` — 5- or 6-field cron shape for schedules,
 *   - `parseWith` / `safeParseWith` — the two sanctioned entry points every
 *     other module uses to validate untrusted input (OsError('schema_invalid')
 *     on failure — never raw ZodErrors crossing module boundaries).
 */

import { z } from "zod";

import { OsError } from "@/main/os/kernel/errors";
import { type Result, err, ok } from "@/main/os/kernel/result";

import { TABLES } from "./shared";
import type {
  ApprovalPreview,
  ApprovalRecord,
  ApprovalStatus,
  AuditActor,
  AuditEntry,
  CheckpointRecord,
  Connection,
  ConnectionProvider,
  Conversation,
  ConversationMode,
  FileRecord,
  FileSource,
  MemoryRecord,
  MemorySourceKind,
  MemorySensitivity,
  MemoryType,
  MemoryWriteProposal,
  Message,
  NotificationKind,
  NotificationRecord,
  OsUser,
  Role,
  ScheduleRecord,
  TaskRecord,
  TaskStatus,
  ToolCallPlan,
  ToolTraceEvent,
} from "./shared";
import type { Space } from "@/main/os/kernel/space";

/* ---------------------------------------------------------------- */
/* Shared primitives                                                 */
/* ---------------------------------------------------------------- */

/**
 * ISO-8601 instant string: `YYYY-MM-DDTHH:MM:SS(.fff)?(Z|±HH:MM)`.
 * Every `…At` / `createdAt` / `updatedAt` field in the OS uses this shape
 * (`clock.iso()` emits exactly this). Calendar days use `zDateDay` instead.
 */
export const zIso = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
    "expected an ISO-8601 instant (e.g. 2027-01-04T09:00:00.000Z)"
  );

/** Calendar day string `YYYY-MM-DD` (birthdays, trip days, bill due dates). */
export const zDateDay = z
  .string()
  .regex(
    /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/,
    "expected a YYYY-MM-DD calendar day"
  );

/** Wall-clock time of day `HH:MM` on a 24h dial (itinerary item times). */
export const zTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "expected an HH:MM 24h time");

/** Non-empty identifier (id, foreign id, keyring ref) — 128 chars cap. */
export const zId = z.string().min(1).max(128);

/**
 * Sealed content envelope (`…Enc` fields). Non-empty by contract: an empty
 * envelope would mean "encrypted nothing", which is always a bug upstream.
 * Envelope internals (version, nonce, tag) belong to `wall/keys`, not schemas.
 */
export const zContentEnc = z.string().min(1);

/** ISO-4217 alpha currency code, e.g. `EUR`, `USD`, `CHF`. */
export const zCurrency = z
  .string()
  .regex(/^[A-Z]{3}$/, "expected a 3-letter ISO-4217 currency code");

/** Confidence score in [0, 1] — inferred memories start at 0.6, never 1.0. */
export const zConfidence = z.number().min(0).max(1);

/** Cron expression shape: 5 or 6 whitespace-separated fields (no semantics). */
export const zCron = z
  .string()
  .regex(
    /^\S+(\s+\S+){4,5}$/,
    "expected a 5- or 6-field cron expression (e.g. '30 9 * * 1')"
  );

/** Lowercase SHA-256 hex digest (64 chars) — approval argument hashes. */
export const zArgsHash = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "expected a lowercase sha-256 hex digest");

/** The two sealed spaces; stamped on every persisted row. */
const SPACE_VALUES = ["home", "desk"] as const satisfies readonly Space[];
export const zSpace = z.enum(SPACE_VALUES);

/** Persisted table names (mirrors `TABLES` in shared.ts). */
export const zTableName = z.enum(TABLES);

/** Compile-time proof that two structural types are mutually assignable. */
export type SchemaMatches<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

/* ---------------------------------------------------------------- */
/* Enumerations (mirror shared.ts exactly)                            */
/* ---------------------------------------------------------------- */

const ROLE_VALUES = ["user", "assistant", "system"] as const satisfies readonly Role[];
/** Chat role for a message turn. */
export const zRole = z.enum(ROLE_VALUES);

const MEMORY_SOURCE_KIND_VALUES = ["user", "agent_inferred", "file", "connector"] as const satisfies readonly MemorySourceKind[];
/** Where a memory came from — only `user` rows are treated as ground truth. */
export const zMemorySourceKind = z.enum(MEMORY_SOURCE_KIND_VALUES);

const MEMORY_SENSITIVITY_VALUES = ["normal", "sensitive"] as const satisfies readonly MemorySensitivity[];
/** Memory sensitivity tier — `sensitive` rows require an extra unlock. */
export const zMemorySensitivity = z.enum(MEMORY_SENSITIVITY_VALUES);

const CONVERSATION_MODE_VALUES = ["chat", "off_record"] as const satisfies readonly ConversationMode[];
/** Conversation mode — `off_record` rows are never persisted to memory. */
export const zConversationMode = z.enum(CONVERSATION_MODE_VALUES);

const TASK_STATUS_VALUES = [
  "queued",
  "running",
  "awaiting_approval",
  "done",
  "failed",
  "stopped",
] as const satisfies readonly TaskStatus[];
/** Lifecycle states of an agent task/loop run. */
export const zTaskStatus = z.enum(TASK_STATUS_VALUES);

const APPROVAL_STATUS_VALUES = ["pending", "approved", "rejected", "expired"] as const satisfies readonly ApprovalStatus[];
/** Approval gate state — bindings between a user decision and an args hash. */
export const zApprovalStatus = z.enum(APPROVAL_STATUS_VALUES);

const CONNECTION_PROVIDER_VALUES = [
  "google",
  "microsoft",
  "slack",
  "github",
  "notion",
  "travel",
  "bank",
  "mail",
] as const satisfies readonly ConnectionProvider[];
/** Connector providers the OS can link against (per-space walls apply). */
export const zConnectionProvider = z.enum(CONNECTION_PROVIDER_VALUES);

const AUDIT_ACTOR_VALUES = ["user", "agent", "bridge", "system"] as const satisfies readonly AuditActor[];
/** Who performed the audited action. */
export const zAuditActor = z.enum(AUDIT_ACTOR_VALUES);

const NOTIFICATION_KIND_VALUES = [
  "approval",
  "reminder",
  "deadline",
  "bill",
  "trip",
  "reply",
  "system",
] as const satisfies readonly NotificationKind[];
/** Notification categories — drives lock-screen blind copy. */
export const zNotificationKind = z.enum(NOTIFICATION_KIND_VALUES);

const MEMORY_TYPE_VALUES = [
  "people",
  "life_fact",
  "sensitive",
  "record",
  "moment",
  "client",
  "project",
  "method",
  "technical",
  "open_loop",
  "preference",
] as const satisfies readonly MemoryType[];
/** Memory families — first five are Home-native, next five Desk-native. */
export const zMemoryType = z.enum(MEMORY_TYPE_VALUES);

const FILE_SOURCE_VALUES = ["upload", "agent", "connector", "vault"] as const satisfies readonly FileSource[];
/** How a file entered the space vault. */
export const zFileSource = z.enum(FILE_SOURCE_VALUES);

const TOOL_TRACE_STATUS_VALUES = [
  "executed",
  "refused",
  "awaiting_approval",
  "failed",
] as const satisfies readonly ToolTraceEvent["status"][];
/** Per-tool-call execution outcome attached to assistant messages. */
export const zToolTraceStatus = z.enum(TOOL_TRACE_STATUS_VALUES);

const CONNECTION_STATUS_VALUES = ["connected", "disconnected", "expired"] as const satisfies readonly Connection["status"][];
/** Connection lifecycle state. */
export const zConnectionStatus = z.enum(CONNECTION_STATUS_VALUES);

const AUDIT_RESULT_VALUES = ["ok", "refused", "error"] as const satisfies readonly AuditEntry["result"][];
/** Audit row outcome. */
export const zAuditResult = z.enum(AUDIT_RESULT_VALUES);

/* ---------------------------------------------------------------- */
/* Entity schemas                                                    */
/* ---------------------------------------------------------------- */

/** Validates `OsUser` — the single human behind both sealed spaces. */
export const zOsUser = z.object({
  id: zId,
  createdAt: zIso,
  timezone: z.string().min(1),
  locale: z.string().min(1),
  displayName: z.string().min(1),
});

/** Validates `Conversation` — a chat thread inside one space. */
export const zConversation = z.object({
  id: zId,
  userId: zId,
  space: zSpace,
  title: z.string().min(1),
  mode: zConversationMode,
  createdAt: zIso,
  updatedAt: zIso,
  lastMessagePreview: z.string().nullable(),
});

/** Validates `ToolTraceEvent` — one tool call in an assistant turn. */
export const zToolTraceEvent = z.object({
  tool: z.string().min(1),
  at: zIso,
  status: zToolTraceStatus,
  summaryBlind: z.string().min(1),
  latencyMs: z.number().int().min(0),
});

/** Validates `Message` — one chat turn with sealed content envelope. */
export const zMessage = z.object({
  id: zId,
  conversationId: zId,
  role: zRole,
  contentEnc: zContentEnc,
  createdAt: zIso,
  toolTrace: z.array(zToolTraceEvent).optional(),
  modelTag: z.string().min(1).optional(),
});

/** Validates `MemoryRecord` — a sealed, source-tagged memory row. */
export const zMemoryRecord = z.object({
  id: zId,
  userId: zId,
  space: zSpace,
  type: zMemoryType,
  contentEnc: zContentEnc,
  summary: z.string().min(1),
  embeddingEnc: zContentEnc,
  sourceKind: zMemorySourceKind,
  sourceRef: zId.nullable(),
  sensitivity: zMemorySensitivity,
  confidence: zConfidence,
  expiresAt: zIso.nullable(),
  compartment: zId.nullable(),
  pinned: z.boolean(),
  createdAt: zIso,
  updatedAt: zIso,
  deletedAt: zIso.nullable(),
});

/** Validates `MemoryWriteProposal` — pre-write draft awaiting the memory rules. */
export const zMemoryWriteProposal = z.object({
  type: zMemoryType,
  content: z.string().min(1),
  sourceKind: zMemorySourceKind,
  sourceRef: zId.nullable(),
  sensitivity: zMemorySensitivity,
  confidence: zConfidence,
  compartment: zId.nullable().optional(),
});

/** Validates `FileRecord` — a sealed file row in a space vault. */
export const zFileRecord = z.object({
  id: zId,
  userId: zId,
  space: zSpace,
  path: z.string().min(1),
  mime: z.string().min(1),
  bytesEnc: zContentEnc,
  sizeBytes: z.number().int().min(0),
  keyRef: zId,
  sourceKind: zFileSource,
  expiresAt: zIso.nullable(),
  createdAt: zIso,
});

/** Validates `Connection` — an OAuth-style connector link (token by ref only). */
export const zConnection = z.object({
  id: zId,
  userId: zId,
  space: zSpace,
  provider: zConnectionProvider,
  tokenRef: zId,
  scopes: z.array(z.string().min(1)),
  status: zConnectionStatus,
  connectedAt: zIso,
  disconnectedAt: zIso.nullable(),
});

/** Validates `TaskRecord` — an agent loop run with budget accounting. */
export const zTaskRecord = z.object({
  id: zId,
  userId: zId,
  space: zSpace,
  goal: z.string().min(1),
  status: zTaskStatus,
  steps: z.number().int().min(0),
  budgetLimitUnits: z.number().min(0),
  spentUnits: z.number().min(0),
  startedAt: zIso.nullable(),
  finishedAt: zIso.nullable(),
  lastErrorBlind: z.string().min(1).nullable(),
  checkpointRef: zId.nullable(),
  createdAt: zIso,
});

/** Validates `ToolCallPlan` — a planned tool invocation (name + args JSON). */
export const zToolCallPlan = z.object({
  tool: z.string().min(1),
  argsJson: z
    .string()
    .min(1)
    .refine(
      (value) => {
        try {
          JSON.parse(value);
          return true;
        } catch {
          return false;
        }
      },
      { message: "argsJson must be a valid JSON document" }
    ),
});

/** Validates `ApprovalPreview` — the human sentence shown before a decision. */
export const zApprovalPreview = z.object({
  headline: z.string().min(1),
  recipient: z.string().min(1).nullable(),
  amountOrCount: z.string().min(1).nullable(),
  reversible: z.boolean(),
  dataDestination: z.string().min(1).nullable(),
});

/** Validates `ApprovalRecord` — a decision bound to a sha-256 of exact args. */
export const zApprovalRecord = z.object({
  id: zId,
  taskId: zId.nullable(),
  userId: zId,
  space: zSpace,
  tool: z.string().min(1),
  argsHash: zArgsHash,
  previewJson: z
    .string()
    .min(1)
    .refine(
      (value) => {
        try {
          JSON.parse(value);
          return true;
        } catch {
          return false;
        }
      },
      { message: "previewJson must be a valid JSON document" }
    ),
  status: zApprovalStatus,
  expiresAt: zIso,
  decidedAt: zIso.nullable(),
  decidedBy: zId.nullable(),
  createdAt: zIso,
});

/** Validates `CheckpointRecord` — sealed loop state for pause/resume. */
export const zCheckpointRecord = z.object({
  id: zId,
  taskId: zId,
  space: zSpace,
  stateEnc: zContentEnc,
  stepIndex: z.number().int().min(0),
  createdAt: zIso,
});

/** Validates `ScheduleRecord` — a cron-driven standing instruction. */
export const zScheduleRecord = z.object({
  id: zId,
  userId: zId,
  space: zSpace,
  cron: zCron,
  instruction: z.string().min(1),
  enabled: z.boolean(),
  lastRunAt: zIso.nullable(),
  nextRunAt: zIso.nullable(),
  createdAt: zIso,
});

/** Validates `AuditEntry` — content-blind action log (ids only, no content). */
export const zAuditEntry = z.object({
  id: zId,
  userId: zId,
  space: zSpace,
  actor: zAuditActor,
  action: z.string().min(1),
  objectRef: zId,
  result: zAuditResult,
  createdAt: zIso,
});

/** Validates `NotificationRecord` — blind title, sealed in-app body. */
export const zNotificationRecord = z.object({
  id: zId,
  userId: zId,
  space: zSpace,
  kind: zNotificationKind,
  titleBlind: z.string().min(1),
  bodyEnc: zContentEnc,
  readAt: zIso.nullable(),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Compile-time guards: zod output ⇄ shared.ts interface             */
/* ---------------------------------------------------------------- */

const _guardOsUser: SchemaMatches<OsUser, z.infer<typeof zOsUser>> = true;
const _guardConversation: SchemaMatches<Conversation, z.infer<typeof zConversation>> = true;
const _guardMessage: SchemaMatches<Message, z.infer<typeof zMessage>> = true;
const _guardToolTraceEvent: SchemaMatches<ToolTraceEvent, z.infer<typeof zToolTraceEvent>> = true;
const _guardMemoryRecord: SchemaMatches<MemoryRecord, z.infer<typeof zMemoryRecord>> = true;
const _guardMemoryWriteProposal: SchemaMatches<MemoryWriteProposal, z.infer<typeof zMemoryWriteProposal>> = true;
const _guardFileRecord: SchemaMatches<FileRecord, z.infer<typeof zFileRecord>> = true;
const _guardConnection: SchemaMatches<Connection, z.infer<typeof zConnection>> = true;
const _guardTaskRecord: SchemaMatches<TaskRecord, z.infer<typeof zTaskRecord>> = true;
const _guardToolCallPlan: SchemaMatches<ToolCallPlan, z.infer<typeof zToolCallPlan>> = true;
const _guardApprovalPreview: SchemaMatches<ApprovalPreview, z.infer<typeof zApprovalPreview>> = true;
const _guardApprovalRecord: SchemaMatches<ApprovalRecord, z.infer<typeof zApprovalRecord>> = true;
const _guardCheckpointRecord: SchemaMatches<CheckpointRecord, z.infer<typeof zCheckpointRecord>> = true;
const _guardScheduleRecord: SchemaMatches<ScheduleRecord, z.infer<typeof zScheduleRecord>> = true;
const _guardAuditEntry: SchemaMatches<AuditEntry, z.infer<typeof zAuditEntry>> = true;
const _guardNotificationRecord: SchemaMatches<NotificationRecord, z.infer<typeof zNotificationRecord>> = true;

/* ---------------------------------------------------------------- */
/* Parse entry points                                                */
/* ---------------------------------------------------------------- */

/**
 * Builds the content-blind error detail for a failed zod parse: issue count
 * and the first issue's field path. Never embeds values or issue messages
 * (they can echo untrusted content and would leak into logs).
 */
function issueDetail(error: z.ZodError): Record<string, string | number> {
  const first = error.issues[0];
  const firstPath = first
    ? first.path
        .filter((key) => typeof key !== "symbol")
        .map((key) => String(key))
        .join(".")
    : "";
  return { issueCount: error.issues.length, firstPath };
}

/**
 * Parse `value` with `schema` or throw `OsError('schema_invalid')`.
 * The single sanctioned throwing validator: raw ZodErrors must never escape
 * a module boundary (they carry raw input in messages).
 */
export function parseWith<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new OsError("schema_invalid", `schema validation failed (${parsed.error.issues.length} issue(s))`, {
    detail: issueDetail(parsed.error),
  });
}

/**
 * Parse `value` with `schema` into a `Result<T>` — `ok(value)` or
 * `err(OsError('schema_invalid'))`. Use inside pipelines where exceptions
 * would be too coarse (memory writes, tool arg checks).
 */
export function safeParseWith<T>(schema: z.ZodType<T>, value: unknown): Result<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return ok(parsed.data);
  return err(
    new OsError("schema_invalid", `schema validation failed (${parsed.error.issues.length} issue(s))`, {
      detail: issueDetail(parsed.error),
    })
  );
}
