/**
 * Zod schemas for `NormalizedRecord` — the unified envelope for data-platform
 * connectors (tasks, docs, tickets, files, calendar events, notes). Records
 * carry kind-specific payloads inside `fields` (validated per-kind by the
 * connector), while identity/lifecycle metadata stays uniform so the agent's
 * tool layer can treat every data platform the same way.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../errors/index.js';
import { NormalizedAttachmentSchema } from './message.js';

/** Supported record kinds. */
export const RecordKindSchema = z.enum(['task', 'doc', 'ticket', 'file', 'event', 'note']);
export type RecordKind = z.infer<typeof RecordKindSchema>;

/** Record workflow status (normalized; platforms map to/from their own states). */
export const RecordStatusSchema = z.enum(['open', 'in-progress', 'blocked', 'done', 'cancelled', 'archived']);
export type RecordStatus = z.infer<typeof RecordStatusSchema>;

/** Priority buckets (platform-specific scales map onto these). */
export const RecordPrioritySchema = z.enum(['urgent', 'high', 'medium', 'low', 'none']);
export type RecordPriority = z.infer<typeof RecordPrioritySchema>;

/** A person reference inside a record (assignee, reporter, attendee). */
export const RecordActorSchema = z.object({
  platformUserId: z.string().min(1),
  displayName: z.string().nullable().default(null),
  email: z.string().email().nullable().default(null),
});
export type RecordActor = z.infer<typeof RecordActorSchema>;

/** Timestamp range for calendar-style events. */
export const RecordTimeRangeSchema = z.object({
  startAt: z.number().int().nonnegative(),
  endAt: z.number().int().nonnegative().nullable().default(null),
  allDay: z.boolean().default(false),
  timeZone: z.string().nullable().default(null),
});
export type RecordTimeRange = z.infer<typeof RecordTimeRangeSchema>;

/**
 * The unified record envelope. `fields` is intentionally open
 * (`Record<string, unknown>`) — per-kind validation lives in the connector's
 * own schemas; the envelope guarantees the invariant core.
 */
export const NormalizedRecordSchema = z.object({
  id: z.string().min(1),
  platform: z.string().min(1),
  kind: RecordKindSchema,
  title: z.string().default(''),
  /** Markdown body (description / doc content / event notes). */
  description: z.string().default(''),
  status: RecordStatusSchema.nullable().default(null),
  priority: RecordPrioritySchema.default('none'),
  assignees: z.array(RecordActorSchema).default([]),
  reporter: RecordActorSchema.nullable().default(null),
  labels: z.array(z.string()).default([]),
  /** Parent record id (task in project, ticket in epic, comment on doc...). */
  parentId: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
  attachments: z.array(NormalizedAttachmentSchema).default([]),
  timing: RecordTimeRangeSchema.nullable().default(null),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  deletedAt: z.number().int().nonnegative().nullable().default(null),
  /** Optimistic-concurrency version when the platform provides one. */
  version: z.number().int().nonnegative().default(1),
  /** Kind-specific payload (open on purpose — see file doc). */
  fields: z.record(z.string(), z.unknown()).default({}),
});
export type NormalizedRecord = z.infer<typeof NormalizedRecordSchema>;

/** Query for record listing (pagination by cursor). */
export const RecordQuerySchema = z.object({
  kinds: z.array(RecordKindSchema).default([]),
  updatedSince: z.number().int().nonnegative().nullable().default(null),
  limit: z.number().int().positive().max(500).default(50),
  /** Opaque platform cursor for the next page. */
  cursor: z.string().nullable().default(null),
  /** Free-text filter when the platform supports server-side search. */
  search: z.string().nullable().default(null),
});
export type RecordQuery = z.infer<typeof RecordQuerySchema>;

/** One page of a record listing. */
export const RecordPageSchema = z.object({
  records: z.array(NormalizedRecordSchema).default([]),
  cursor: z.string().nullable().default(null),
  hasMore: z.boolean().default(false),
});
export type RecordPage = z.infer<typeof RecordPageSchema>;

/** Input for creating a record. */
export const CreateRecordInputSchema = z.object({
  kind: RecordKindSchema,
  title: z.string().default(''),
  description: z.string().default(''),
  status: RecordStatusSchema.nullable().default(null),
  priority: RecordPrioritySchema.default('none'),
  assignees: z.array(RecordActorSchema).default([]),
  labels: z.array(z.string()).default([]),
  parentId: z.string().nullable().default(null),
  timing: RecordTimeRangeSchema.nullable().default(null),
  fields: z.record(z.string(), z.unknown()).default({}),
});
export type CreateRecordInput = z.infer<typeof CreateRecordInputSchema>;

/** Patch for updating a record (undefined fields are left unchanged). */
export const RecordPatchSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  status: RecordStatusSchema.nullable().optional(),
  priority: RecordPrioritySchema.optional(),
  assignees: z.array(RecordActorSchema).optional(),
  labels: z.array(z.string()).optional(),
  timing: RecordTimeRangeSchema.nullable().optional(),
  /** Merge (not replace) into `fields` when present. */
  fieldPatch: z.record(z.string(), z.unknown()).optional(),
});
export type RecordPatch = z.infer<typeof RecordPatchSchema>;

/** Change kinds emitted by watchRecords / record events. */
export const RecordChangeSchema = z.enum(['created', 'updated', 'deleted', 'restored']);
export type RecordChange = z.infer<typeof RecordChangeSchema>;

/** Parse + validate a record envelope, throwing the typed error on failure. */
export function parseNormalizedRecord(input: unknown): NormalizedRecord {
  const result = NormalizedRecordSchema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod('normalized-record', result.error);
  }
  return result.data;
}

/* ---------------- kind-specific `fields` validators (reference) ---------------- */

/** Fields contract for 'task' records (used by connectors + tests). */
export const TaskFieldsSchema = z.object({
  estimateMinutes: z.number().int().nonnegative().nullable().default(null),
  dueAt: z.number().int().nonnegative().nullable().default(null),
  checklist: z.array(z.object({ text: z.string(), done: z.boolean().default(false) })).default([]),
});

/** Fields contract for 'event' (calendar) records. */
export const EventFieldsSchema = z.object({
  location: z.string().nullable().default(null),
  attendees: z.array(RecordActorSchema).default([]),
  recurrenceRule: z.string().nullable().default(null),
});

/** Fields contract for 'ticket' records. */
export const TicketFieldsSchema = z.object({
  severity: z.enum(['sev1', 'sev2', 'sev3', 'sev4']).nullable().default(null),
  queue: z.string().nullable().default(null),
  slaDueAt: z.number().int().nonnegative().nullable().default(null),
});
