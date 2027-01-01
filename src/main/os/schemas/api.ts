/**
 * SelfImpulse OS — schemas/api
 *
 * Zod request/response contracts for the OS HTTP API. This file owns SHAPES
 * only — routes live elsewhere and must parse every request body through
 * these schemas (`parseWith` / `safeParseWith`), never ad-hoc. Response
 * bodies always use one of the two envelopes: `ApiOk<T>` (`{ok:true,data}`) or
 * `ApiErr` (`{ok:false,error:{code,message,detail}}`) — error `code`s are the
 * canonical `OsErrorCode` strings so clients branch on machines, not prose.
 */

import { z } from "zod";

import type { OsErrorCode } from "@/main/os/kernel/errors";
import type { Space } from "@/main/os/kernel/space";
import {
  zContentEnc,
  zId,
  zIso,
  zMemorySensitivity,
  zSpace,
  zTableName,
  type SchemaMatches,
} from "./zod";
import type { MemorySensitivity, TableName } from "./shared";

/* ---------------------------------------------------------------- */
/* Requests                                                          */
/* ---------------------------------------------------------------- */

/** Start (or continue) a chat turn in one space. */
export interface ChatStartRequest {
  /** Existing conversation id, omitted to open a new conversation. */
  conversationId?: string;
  /** The user's message text (sealed before rest by the transport layer). */
  message: string;
}

/** User pressed stop on a running task. */
export interface TaskStopRequest {
  /** The running task's id. */
  taskId: string;
  /** Optional short reason (user-typed; never echoed into audit rows). */
  reason?: string | null;
}

/** The user's decision on a pending approval. */
export type ApprovalDecision = "approved" | "rejected";

/** Body for the approval decide route (approval id rides on the path). */
export interface ApprovalDecideRequest {
  decision: ApprovalDecision;
}

/** What to do to a memory row from the memory screen. */
export type MemoryEditAction = "update" | "delete";

/** Field-level patch for `update` — all optional, sealed content excluded. */
export interface MemoryEditPatch {
  summary?: string;
  sensitivity?: MemorySensitivity;
  pinned?: boolean;
  expiresAt?: string | null;
}

/** Product law #3 surface: the user edits/deletes what an agent remembered. */
export interface MemoryEditRequest {
  memoryId: string;
  action: MemoryEditAction;
  patch?: MemoryEditPatch;
}

/** Toggle a connection on/off. */
export interface ConnectionToggleRequest {
  connectionId: string;
  enabled: boolean;
}

/** Metadata that accompanies a file upload into a space vault. */
export interface FilesUploadMeta {
  filename: string;
  mime: string;
  sizeBytes: number;
  /** Retention override; null = keep until user deletes (product law #3). */
  expiresAt?: string | null;
  /** Sealed human note about the file. */
  noteEnc?: string;
}

/** Request an export of everything one space remembers about the user. */
export interface ExportRequest {
  /** Exports are strictly per-space — never a combined dump across the wall. */
  space: Space;
  format: "json" | "markdown";
  /** Table filter (values from `TABLES`); omitted = everything in that space. */
  tables?: TableName[];
}

/* ---------------------------------------------------------------- */
/* Response envelopes                                                 */
/* ---------------------------------------------------------------- */

/** Success envelope — `{ ok: true, data: T }`. */
export interface ApiOk<T> {
  ok: true;
  data: T;
}

/** Machine-readable error body. */
export interface ApiErrorBody {
  code: OsErrorCode;
  message: string;
  detail?: Record<string, string | number | boolean | null>;
}
/** Failure envelope — `{ ok: false, error: {...} }`. */
export interface ApiErr {
  ok: false;
  error: ApiErrorBody;
}

/* ---------------------------------------------------------------- */
/* Request schemas                                                    */
/* ---------------------------------------------------------------- */

/** Validates `ChatStartRequest`. */
export const zChatStartRequest = z.object({
  conversationId: zId.optional(),
  message: z.string().min(1).max(20_000),
});

/** Validates `TaskStopRequest`. */
export const zTaskStopRequest = z.object({
  taskId: zId,
  reason: z.string().min(1).max(500).nullable().optional(),
});

const APPROVAL_DECISION_VALUES = ["approved", "rejected"] as const satisfies readonly ApprovalDecision[];
/** Validates `ApprovalDecision`. */
export const zApprovalDecision = z.enum(APPROVAL_DECISION_VALUES);

/** Validates `ApprovalDecideRequest`. */
export const zApprovalDecideRequest = z.object({
  decision: zApprovalDecision,
});

const MEMORY_EDIT_ACTION_VALUES = ["update", "delete"] as const satisfies readonly MemoryEditAction[];
/** Validates `MemoryEditAction`. */
export const zMemoryEditAction = z.enum(MEMORY_EDIT_ACTION_VALUES);

/** Validates `MemoryEditPatch` — exactly the user-controllable fields. */
export const zMemoryEditPatch = z.object({
  summary: z.string().min(1).optional(),
  sensitivity: zMemorySensitivity.optional(),
  pinned: z.boolean().optional(),
  expiresAt: zIso.nullable().optional(),
});

/** Validates `MemoryEditRequest` — `patch` required only for `update`. */
export const zMemoryEditRequest = z
  .object({
    memoryId: zId,
    action: zMemoryEditAction,
    patch: zMemoryEditPatch.optional(),
  })
  .refine((req) => req.action === "delete" || req.patch !== undefined, {
    message: "action 'update' requires a patch object",
    path: ["patch"],
  });

/** Validates `ConnectionToggleRequest`. */
export const zConnectionToggleRequest = z.object({
  connectionId: zId,
  enabled: z.boolean(),
});

/** Validates `FilesUploadMeta`. */
export const zFilesUploadMeta = z.object({
  filename: z.string().min(1).max(512),
  mime: z.string().min(1).max(255),
  sizeBytes: z.number().int().min(1),
  expiresAt: zIso.nullable().optional(),
  noteEnc: zContentEnc.optional(),
});

const EXPORT_FORMAT_VALUES = ["json", "markdown"] as const;
/** Validates `ExportRequest` — table names must come from `TABLES`. */
export const zExportRequest = z.object({
  space: zSpace,
  format: z.enum(EXPORT_FORMAT_VALUES),
  tables: z.array(zTableName).optional(),
});

/* ---------------------------------------------------------------- */
/* Response envelope schemas + helpers                                */
/* ---------------------------------------------------------------- */

/**
 * The `OsErrorCode` strings as a runtime list — API error envelopes carry
 * exactly these codes (kept in lock-step with kernel/errors via `satisfies`).
 */
export const API_ERROR_CODES = [
  "wall_violation",
  "wrong_space",
  "not_found",
  "policy_denied",
  "approval_required",
  "approval_expired",
  "approval_mismatch",
  "injection_blocked",
  "storage_corrupt",
  "storage_locked",
  "crypto_failure",
  "schema_invalid",
  "task_limit",
  "task_stopped",
  "model_unavailable",
  "model_degraded",
  "connector_disconnected",
  "connector_scope",
  "quota_exceeded",
  "unauthorized",
  "conflict",
  "bad_request",
  "internal",
] as const satisfies readonly OsErrorCode[];

/** Validates `ApiErrorBody` — codes are exactly the `OsErrorCode` strings. */
export const zApiErrorBody = z.object({
  code: z.enum(API_ERROR_CODES),
  message: z.string().min(1),
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

/** Validates `ApiErr`. */
export const zApiErr = z.object({
  ok: z.literal(false),
  error: zApiErrorBody,
});

/**
 * Builds the success envelope schema around a data schema — responses are
 * validated before leaving a route, so envelope drift fails fast in tests.
 */
export function zApiOk<T>(data: z.ZodType<T>): z.ZodType<ApiOk<T>> {
  return z.object({ ok: z.literal(true), data });
}

/** Wrap `data` in the success envelope `{ ok: true, data }`. */
export function apiEnvelopeOk<T>(data: T): ApiOk<T> {
  return { ok: true, data };
}

/**
 * Wrap an OS error code + message in the failure envelope. `detail` must stay
 * content-blind (ids, counts, paths — never message content).
 */
export function apiEnvelopeErr(
  code: OsErrorCode,
  message: string,
  detail?: Record<string, string | number | boolean | null>
): ApiErr {
  return { ok: false, error: { code, message, ...(detail ? { detail } : {}) } };
}

/* ---------------------------------------------------------------- */
/* Compile-time guards: zod output ⇄ interface                       */
/* ---------------------------------------------------------------- */

const _guardChatStartRequest: SchemaMatches<ChatStartRequest, z.infer<typeof zChatStartRequest>> = true;
const _guardTaskStopRequest: SchemaMatches<TaskStopRequest, z.infer<typeof zTaskStopRequest>> = true;
const _guardApprovalDecideRequest: SchemaMatches<ApprovalDecideRequest, z.infer<typeof zApprovalDecideRequest>> = true;
const _guardMemoryEditRequest: SchemaMatches<MemoryEditRequest, z.infer<typeof zMemoryEditRequest>> = true;
const _guardConnectionToggleRequest: SchemaMatches<ConnectionToggleRequest, z.infer<typeof zConnectionToggleRequest>> = true;
const _guardFilesUploadMeta: SchemaMatches<FilesUploadMeta, z.infer<typeof zFilesUploadMeta>> = true;
const _guardExportRequest: SchemaMatches<ExportRequest, z.infer<typeof zExportRequest>> = true;
const _guardApiErr: SchemaMatches<ApiErr, z.infer<typeof zApiErr>> = true;
const _guardApiErrorBody: SchemaMatches<ApiErrorBody, z.infer<typeof zApiErrorBody>> = true;
