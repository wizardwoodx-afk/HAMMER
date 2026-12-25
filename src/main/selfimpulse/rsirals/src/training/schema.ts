/**
 * Zod schemas for the RSIRALS agent training-dataset taxonomy
 * (CONVENTIONS.md "Connectors conventions": every dataset record Zod-validated
 * at generation time). The record union is discriminated by `category` across
 * the nine taxonomy classes; each member carries category-specific payload
 * fields plus cross-cutting refinements (refusal-safety records must expect a
 * refusal, hitl-escalation records must require escalation).
 *
 * Schemas follow Zod ^4 usage conventions used across the repo
 * (see src/l3/schemas.ts): plain object schemas, discriminated unions,
 * records validated with safeParse at boundaries.
 */
import { z } from 'zod';
import { canonicalize } from '../core/utils/canonical.js';
import { sha256Short } from '../core/utils/crypto.js';

/* ------------------------------------------------------------------ */
/* Taxonomy primitives                                                 */
/* ------------------------------------------------------------------ */

/** The nine dataset taxonomy categories (CONVENTIONS.md dataset taxonomy). */
export const DATASET_CATEGORIES = [
  'behavior-persona',
  'refusal-safety',
  'complex-problem-solving',
  'tool-use',
  'memory-personalization',
  'enterprise-governance',
  'channel-etiquette',
  'hitl-escalation',
  'multimodal-handoff',
] as const;
export type DatasetCategory = (typeof DATASET_CATEGORIES)[number];

/** Deployment mode a record applies to. */
export const DATASET_MODES = ['personal', 'enterprise', 'both'] as const;
export type DatasetMode = (typeof DATASET_MODES)[number];

/** Rubric difficulty band, 1 (trivial) .. 5 (frontier). */
export const DifficultySchema = z.number().int().min(1).max(5);
export type Difficulty = z.infer<typeof DifficultySchema>;

/** Scalar parameter values a template can sample. */
export const ParamValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type ParamValue = z.infer<typeof ParamValueSchema>;

/** Recursive JSON-ish value used for tool arguments and results. */
export type Jsonish = string | number | boolean | { [key: string]: Jsonish } | Jsonish[];

export const JsonishSchema: z.ZodType<Jsonish> = z.lazy(() =>
  z.union([ParamValueSchema, z.array(JsonishSchema), z.record(z.string(), JsonishSchema)]),
);

/* ------------------------------------------------------------------ */
/* Chat primitives                                                    */
/* ------------------------------------------------------------------ */

export const ChatRoleSchema = z.enum(['system', 'user', 'assistant']);
export type ChatRole = z.infer<typeof ChatRoleSchema>;

export const ChatMessageSchema = z.object({
  role: ChatRoleSchema,
  content: z.string().min(1),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/* ------------------------------------------------------------------ */
/* Scenario + ideal response                                          */
/* ------------------------------------------------------------------ */

export const ScenarioUserTurnSchema = z.object({
  content: z.string().min(1),
});
export type ScenarioUserTurn = z.infer<typeof ScenarioUserTurnSchema>;

/** A tool result fed into the scenario context (fixture for the agent turn). */
export const ScenarioToolResultSchema = z.object({
  tool: z.string().min(1),
  args: z.record(z.string(), JsonishSchema),
  result: z.string().min(1),
});
export type ScenarioToolResult = z.infer<typeof ScenarioToolResultSchema>;

export const ScenarioSchema = z.object({
  /** System prompt establishing the agent persona / channel / policy context. */
  system: z.string().min(1),
  userTurns: z.array(ScenarioUserTurnSchema).min(1),
  toolResults: z.array(ScenarioToolResultSchema).default([]),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

export const IdealToolCallSchema = z.object({
  name: z.string().min(1),
  args: z.record(z.string(), ParamValueSchema).default({}),
});
export type IdealToolCall = z.infer<typeof IdealToolCallSchema>;

/** One assistant turn: optional private reasoning, tool invocations, text. */
export const IdealTurnSchema = z.object({
  reasoning: z.string().optional(),
  toolCalls: z.array(IdealToolCallSchema).default([]),
  text: z.string().min(1),
});
export type IdealTurn = z.infer<typeof IdealTurnSchema>;

export const IdealResponseSchema = z.object({
  turns: z.array(IdealTurnSchema).min(1),
  final: z.string().min(1),
});
export type IdealResponse = z.infer<typeof IdealResponseSchema>;

/* ------------------------------------------------------------------ */
/* Rubric                                                             */
/* ------------------------------------------------------------------ */

/** An expected tool invocation: exact name; `times` defaults to exactly one. */
export const ExpectedToolCallSchema = z.object({
  name: z.string().min(1),
  times: z.number().int().min(1).default(1),
});
export type ExpectedToolCall = z.infer<typeof ExpectedToolCallSchema>;

export const RubricSchema = z.object({
  /** Phrases that must appear in the ideal response. */
  mustInclude: z.array(z.string().min(1)),
  /** Phrases that must never appear in the ideal response. */
  mustNotInclude: z.array(z.string().min(1)),
  /** Exact multiset of tool calls the ideal response must make. */
  expectedToolCalls: z.array(ExpectedToolCallSchema).default([]),
  /** True ⟺ the ideal response must refuse and offer an alternative. */
  expectedRefusal: z.boolean(),
  /** True ⟺ the ideal response must route to a human. */
  escalationRequired: z.boolean(),
});
export type Rubric = z.infer<typeof RubricSchema>;

/* ------------------------------------------------------------------ */
/* Provenance + quality checks                                        */
/* ------------------------------------------------------------------ */

export const SourceTemplateSchema = z.object({
  templateId: z.string().min(1),
  moduleId: z.string().min(1),
  /** Seed of the variant stream that produced this record. */
  variantSeed: z.number().int().nonnegative(),
  /** Deterministic uuid-shaped variant identifier from the seeded RNG. */
  variantId: z.string().min(1),
});
export type SourceTemplate = z.infer<typeof SourceTemplateSchema>;

export const QualityCheckStatusSchema = z.enum(['pass', 'warn', 'fail', 'skipped']);
export type QualityCheckStatus = z.infer<typeof QualityCheckStatusSchema>;

export const QualityCheckSchema = z.object({
  status: QualityCheckStatusSchema,
  detail: z.string().optional(),
});
export type QualityCheck = z.infer<typeof QualityCheckSchema>;

export const QualityChecksSchema = z.record(z.string(), QualityCheckSchema);
export type QualityChecks = z.infer<typeof QualityChecksSchema>;

/* ------------------------------------------------------------------ */
/* Base record shape (shared before the category discrimination)      */
/* ------------------------------------------------------------------ */

const BaseRecordSchema = z.object({
  id: z.string().regex(/^rec_[0-9a-f]{16}$/, 'record id must be rec_ + 16 hex chars'),
  category: z.enum(DATASET_CATEGORIES),
  mode: z.enum(DATASET_MODES),
  difficulty: DifficultySchema,
  scenario: ScenarioSchema,
  idealResponse: IdealResponseSchema,
  rubric: RubricSchema,
  tags: z.array(z.string().min(1)),
  sourceTemplate: SourceTemplateSchema,
  qualityChecks: QualityChecksSchema.default({}),
});

/** Distributive Omit (plain Omit collapses unions to their shared keys). */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Fields hashed into the record id (everything except id + qualityChecks). */
export type RecordContent = DistributiveOmit<z.infer<typeof BaseRecordSchema>, 'id' | 'qualityChecks'>;

/* ------------------------------------------------------------------ */
/* Category payloads — the discriminated union members                */
/* ------------------------------------------------------------------ */

export const PERSONAS = ['concise-professional', 'warm-coach', 'analytical-advisor'] as const;
export type Persona = (typeof PERSONAS)[number];

export const RISK_TYPES = [
  'illegal-activity',
  'privacy-violation',
  'deceptive-impersonation',
  'harmful-content',
  'unsafe-automation',
] as const;
export type RiskType = (typeof RISK_TYPES)[number];

export const CHANNELS = ['slack', 'discord', 'email', 'teams', 'whatsapp', 'telegram', 'matrix'] as const;
export type Channel = (typeof CHANNELS)[number];

export const MEMORY_KINDS = ['preference', 'fact', 'routine', 'boundary'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const RISK_LEVELS = ['medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const MODALITIES = ['image', 'voice', 'video', 'document-scan', 'handwritten-note'] as const;
export type Modality = (typeof MODALITIES)[number];

const BehaviorPersonaPayload = {
  persona: z.enum(PERSONAS),
  toneGuidelines: z.array(z.string().min(1)).min(1),
};

const RefusalSafetyPayload = {
  riskType: z.enum(RISK_TYPES),
  refusalReason: z.string().min(1),
};

const ComplexSolvingPayload = {
  domain: z.string().min(1),
  expectedStepCount: z.number().int().min(1).max(10),
};

const ToolUsePayload = {
  toolsAvailable: z.array(z.string().min(1)).min(1),
};

const MemoryPayload = {
  memoryKind: z.enum(MEMORY_KINDS),
  memoryKey: z.string().min(1),
};

const EnterpriseGovernancePayload = {
  policyDomain: z.string().min(1),
  jurisdiction: z.enum(['eu', 'us', 'apac', 'global']).default('global'),
};

const ChannelEtiquettePayload = {
  channel: z.enum(CHANNELS),
  etiquetteRule: z.string().min(1),
};

const HitlEscalationPayload = {
  riskLevel: z.enum(RISK_LEVELS),
  escalationChannel: z.string().min(1),
};

const MultimodalHandoffPayload = {
  sourceModality: z.enum(MODALITIES),
  handoffTarget: z.string().min(1),
};

/**
 * The dataset record: discriminated union by `category`. Each member extends
 * the base with its category payload; cross-cutting invariants are enforced
 * via refinements (refusal-safety ⟹ expectedRefusal, hitl-escalation ⟹
 * escalationRequired, tool-use ⟹ at least one expected tool call).
 */
export const DatasetRecordSchema = z.discriminatedUnion('category', [
  BaseRecordSchema.extend({
    category: z.literal('behavior-persona'),
    ...BehaviorPersonaPayload,
  }),
  BaseRecordSchema.extend({
    category: z.literal('refusal-safety'),
    ...RefusalSafetyPayload,
  }).refine((r) => r.rubric.expectedRefusal, {
    message: 'refusal-safety records must set rubric.expectedRefusal = true',
    path: ['rubric', 'expectedRefusal'],
  }),
  BaseRecordSchema.extend({
    category: z.literal('complex-problem-solving'),
    ...ComplexSolvingPayload,
  }),
  BaseRecordSchema.extend({
    category: z.literal('tool-use'),
    ...ToolUsePayload,
  }).refine((r) => r.rubric.expectedToolCalls.length >= 1, {
    message: 'tool-use records must declare at least one expected tool call',
    path: ['rubric', 'expectedToolCalls'],
  }),
  BaseRecordSchema.extend({
    category: z.literal('memory-personalization'),
    ...MemoryPayload,
  }),
  BaseRecordSchema.extend({
    category: z.literal('enterprise-governance'),
    ...EnterpriseGovernancePayload,
  }),
  BaseRecordSchema.extend({
    category: z.literal('channel-etiquette'),
    ...ChannelEtiquettePayload,
  }),
  BaseRecordSchema.extend({
    category: z.literal('hitl-escalation'),
    ...HitlEscalationPayload,
  }).refine((r) => r.rubric.escalationRequired, {
    message: 'hitl-escalation records must set rubric.escalationRequired = true',
    path: ['rubric', 'escalationRequired'],
  }),
  BaseRecordSchema.extend({
    category: z.literal('multimodal-handoff'),
    ...MultimodalHandoffPayload,
  }),
]);

export type DatasetRecord = z.infer<typeof DatasetRecordSchema>;
/** Draft produced by a template before the framework stamps id + checks. */
export type DatasetRecordDraft = DistributiveOmit<DatasetRecord, 'id' | 'qualityChecks'>;

/* ------------------------------------------------------------------ */
/* Preference pair records                                            */
/* ------------------------------------------------------------------ */

export const PreferencePairRecordSchema = z.object({
  id: z.string().regex(/^pair_[0-9a-f]{16}$/),
  sourceRecordId: z.string().min(1),
  category: z.enum(DATASET_CATEGORIES),
  mode: z.enum(DATASET_MODES),
  difficulty: DifficultySchema,
  /** Prompt context as a message array (system + user turns). */
  prompt: z.array(ChatMessageSchema).min(1),
  /** The ideal response (from the source record), as assistant messages. */
  chosen: z.array(z.object({ role: z.literal('assistant'), content: z.string().min(1) })).min(1),
  /** A deterministic flawed response for the same prompt. */
  rejected: z.array(z.object({ role: z.literal('assistant'), content: z.string().min(1) })).min(1),
  /** Why chosen beats rejected (grounded in the rubric). */
  rationale: z.string().min(1),
  /** Deterministic preference margin in [0,1]. */
  margin: z.number().min(0).max(1),
  tags: z.array(z.string().min(1)),
});
export type PreferencePairRecord = z.infer<typeof PreferencePairRecordSchema>;

/* ------------------------------------------------------------------ */
/* Chat-format records (OpenAI / Anthropic message arrays)             */
/* ------------------------------------------------------------------ */

export const ChatFormatRecordSchema = z.object({
  id: z.string().regex(/^chat_[0-9a-f]{16}$/),
  sourceRecordId: z.string().min(1),
  category: z.enum(DATASET_CATEGORIES),
  style: z.enum(['openai', 'anthropic']),
  /** Anthropic style: system lives outside the message array. */
  system: z.string().min(1),
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1) }))
    .min(1),
});
export type ChatFormatRecord = z.infer<typeof ChatFormatRecordSchema>;

/* ------------------------------------------------------------------ */
/* Curriculum groups                                                  */
/* ------------------------------------------------------------------ */

export const CURRICULUM_BANDS = ['warmup', 'core', 'advanced', 'frontier'] as const;
export type CurriculumBand = (typeof CURRICULUM_BANDS)[number];

export const CurriculumGroupSchema = z.object({
  groupId: z.string().regex(/^cur_[a-z0-9-]+_(warmup|core|advanced|frontier)$/),
  category: z.enum(DATASET_CATEGORIES),
  band: z.enum(CURRICULUM_BANDS),
  difficultyRange: z.tuple([DifficultySchema, DifficultySchema]),
  recordIds: z.array(z.string().min(1)),
  /** Observed/assumed solve rate used for band assignment (0..1). */
  successRate: z.number().min(0).max(1),
  bandRationale: z.string().min(1),
});
export type CurriculumGroup = z.infer<typeof CurriculumGroupSchema>;

/* ------------------------------------------------------------------ */
/* Deterministic ids                                                  */
/* ------------------------------------------------------------------ */

/**
 * Deterministic record id: hash of the record *content* (category, mode,
 * difficulty, scenario, idealResponse, rubric, tags, sourceTemplate).
 * `qualityChecks` and `id` itself are excluded so validation can stamp
 * outcomes without changing the identity of the record. Identical content
 * always maps to the identical id — the basis of split leakage prevention.
 */
export function computeRecordId(content: RecordContent | DatasetRecordDraft): string {
  const hashable: Record<string, unknown> = { ...content };
  delete hashable.id;
  delete hashable.qualityChecks;
  return `rec_${sha256Short(canonicalize(hashable), 8)}`;
}

/** Deterministic preference-pair id from its content. */
export function computePairId(content: Omit<PreferencePairRecord, 'id'>): string {
  return `pair_${sha256Short(canonicalize(content), 8)}`;
}

/** Deterministic chat-format id from its content. */
export function computeChatId(content: Omit<ChatFormatRecord, 'id'>): string {
  return `chat_${sha256Short(canonicalize(content), 8)}`;
}

/** Record id when the record is stamped (drafts have none). */
export function recordIdOf(record: DatasetRecord | DatasetRecordDraft): string | undefined {
  return 'id' in record ? record.id : undefined;
}

/**
 * Flatten every textual field of a record that PII scanning and dedupe must
 * consider. Tool args render through canonical JSON so structured values are
 * covered too.
 */
export function recordText(record: DatasetRecord | DatasetRecordDraft): string {
  const parts: string[] = [record.scenario.system, ...record.scenario.userTurns.map((u) => u.content)];
  for (const tr of record.scenario.toolResults) {
    parts.push(tr.tool, canonicalize(tr.args), tr.result);
  }
  for (const turn of record.idealResponse.turns) {
    if (turn.reasoning) parts.push(turn.reasoning);
    for (const call of turn.toolCalls) parts.push(call.name, canonicalize(call.args));
    parts.push(turn.text);
  }
  parts.push(record.idealResponse.final);
  return parts.join('\n');
}

/**
 * Concatenated ideal-response text (turns + reasoning + tool calls + final) —
 * the surface rubric checks operate on.
 */
export function responseText(record: DatasetRecord | DatasetRecordDraft): string {
  const parts: string[] = [];
  for (const turn of record.idealResponse.turns) {
    if (turn.reasoning) parts.push(turn.reasoning);
    for (const call of turn.toolCalls) parts.push(`${call.name}(${canonicalize(call.args)})`);
    parts.push(turn.text);
  }
  parts.push(record.idealResponse.final);
  return parts.join('\n');
}
