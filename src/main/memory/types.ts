/**
 * SelfImpulse — long-term memory: schemas and value types.
 *
 * The memory layer gives coworkers continuity between sessions while
 * treating everything they remember as untrusted until provenance says
 * otherwise. This file defines the vocabulary every other file in the
 * module shares:
 *
 * - **`MemoryKind`** — what flavor of knowledge a record is (fact,
 *   preference, procedure, episode, relationship, entity).
 * - **`SourceClass`** — where a memory came from, ranked by trust:
 *   `user` (a human said it) > `system` (operator configuration) >
 *   `model` (the agent inferred it) > `tool` / `file` (instrumented
 *   sources) > `web` / `web-inferred` (untrusted) > `unknown`.
 * - **`ProvenanceStep` / `ProvenanceChain`** — the acquisition trail:
 *   who captured it, from what source class, through which channel
 *   (conversation, document, browser, api), when, and the pointer needed
 *   to go back to the origin (session id, file path, URL, tool call id).
 *   A memory with no chain does not exist — provenance is the primary
 *   defense (OWASP ASI06: untraceable memory is unremediable memory).
 * - **`MemoryRecord`** — the stored unit: content (redacted at the
 *   boundary), kind, subject scope, taint labels inherited from the
 *   acquisition, trust envelope, lifecycle, classification, tags.
 * - **`MemoryEvent`** — the event-sourced vocabulary (written,
 *   quarantined, retired, purged, patched, confirmed, contradicted,
 *   recalled, flagged, swept) the store reduces.
 *
 * Determinism: nothing in this file calls `Date.now()` or
 * `Math.random()`; timestamps arrive from the caller's injected clock.
 *
 * Public surface: every zod schema (`zMemoryKind`, `zSourceClass`,
 * `zProvenanceStep`, `zProvenanceChain`, `zMemoryRecord`,
 * `zMemoryTrust`, `zMemoryLifecycle`, `zMemoryEvent` …), the inferred
 * types, the constant tables (`MEMORY_KINDS`, `SOURCE_CLASSES`,
 * `SOURCE_CLASS_ORDER`, `LIFECYCLES`) and the default policy
 * (`MEMORY_POLICY_DEFAULTS`).
 */

import { z } from 'zod'

// ---------------------------------------------------------------------------
// Kinds and sources
// ---------------------------------------------------------------------------

/** The flavors of long-term knowledge the memory layer stores. */
export const MEMORY_KINDS = ['fact', 'preference', 'procedure', 'episode', 'relationship', 'entity'] as const
export const zMemoryKind = z.enum(MEMORY_KINDS)
export type MemoryKind = (typeof MEMORY_KINDS)[number]

/** Where a memory came from. Order matters: earlier = more trusted. */
export const SOURCE_CLASSES = [
  'user',
  'system',
  'model',
  'tool',
  'file',
  'web',
  'web-inferred',
  'unknown'
] as const
export const zSourceClass = z.enum(SOURCE_CLASSES)
export type SourceClass = (typeof SOURCE_CLASSES)[number]

/** Rank of a source class (lower = more trusted). */
export const SOURCE_CLASS_ORDER: Readonly<Record<SourceClass, number>> = {
  user: 0,
  system: 1,
  model: 2,
  tool: 3,
  file: 4,
  web: 5,
  'web-inferred': 6,
  unknown: 7
}

/** Acquisition channel — how the content reached the agent. */
export const ACQUISITION_CHANNELS = ['conversation', 'document', 'browser', 'api', 'routine', 'inference'] as const
export const zAcquisitionChannel = z.enum(ACQUISITION_CHANNELS)
export type AcquisitionChannel = (typeof ACQUISITION_CHANNELS)[number]

/** Record lifecycle. */
export const LIFECYCLES = ['active', 'quarantined', 'retired'] as const
export const zMemoryLifecycle = z.enum(LIFECYCLES)
export type MemoryLifecycle = (typeof LIFECYCLES)[number]

// ---------------------------------------------------------------------------
// Provenance
// ---------------------------------------------------------------------------

/** One acquisition step: a link in the chain of custody. */
export const zProvenanceStep = z.object({
  /** Who performed the step: person id, coworker id, or `system:<task>`. */
  actor: z.string().min(1).max(160),
  /** Source class of THIS step. */
  source: zSourceClass,
  /** How the content was acquired in this step. */
  channel: zAcquisitionChannel,
  /** Pointer back to the origin: session id, file path, URL, tool call id. */
  ref: z.string().min(1).max(600),
  /** Human-readable summary of the step (what happened), max ~2 sentences. */
  note: z.string().max(400).default(''),
  /** Epoch ms when the step happened. */
  at: z.number().int().nonnegative()
})
export type ProvenanceStep = z.infer<typeof zProvenanceStep>

/** The full chain of custody: at least one step, newest last. */
export const zProvenanceChain = z.object({
  steps: z.array(zProvenanceStep).min(1).max(24)
})
export type ProvenanceChain = z.infer<typeof zProvenanceChain>

// ---------------------------------------------------------------------------
// Trust
// ---------------------------------------------------------------------------

/** The computed trust envelope of a record. */
export const zMemoryTrust = z.object({
  /** Trust inherited from the provenance chain (weakest-link + length decay). */
  base: z.number().min(0).max(1),
  /** Bonus from independent corroborating sources. */
  corroboration: z.number().min(0).max(1),
  /** Penalty from contradicting records / failed re-verification. */
  penalty: z.number().min(0).max(1),
  /** Final effective trust in [0,1] after caps and floors. */
  effective: z.number().min(0).max(1),
  /** True when an incident forced a demotion cap on this record. */
  demoted: z.boolean().default(false)
})
export type MemoryTrust = z.infer<typeof zMemoryTrust>

// ---------------------------------------------------------------------------
// The record
// ---------------------------------------------------------------------------

/** Data classification label (mirrors the nomos data classes). */
export const DATA_CLASSES = ['public', 'internal', 'confidential', 'restricted', 'sensitive-personal'] as const
export const zDataClass = z.enum(DATA_CLASSES)
export type DataClass = (typeof DATA_CLASSES)[number]

/** A stored memory. */
export const zMemoryRecord = z.object({
  id: z.string().min(8).max(64),
  kind: zMemoryKind,
  /** What the memory is about: a subject key like `person:u_123`, `topic:x` or `global`. */
  subject: z.string().min(1).max(120),
  /** The remembered content, already redacted at the write boundary. */
  content: z.string().min(1).max(4000),
  /** Chain of custody. Never empty. */
  provenance: zProvenanceChain,
  /** Taint labels inherited from the acquisition (ciphercore vocabulary). */
  taint: z.array(z.string().min(1).max(80)).max(16),
  trust: zMemoryTrust,
  lifecycle: zMemoryLifecycle,
  /** Data classification for DLP routing on recall. */
  classification: zDataClass.default('internal'),
  tags: z.array(z.string().min(1).max(40)).max(12).default([]),
  createdAt: z.number().int().nonnegative(),
  /** Last time the record was independently re-confirmed. */
  lastConfirmedAt: z.number().int().nonnegative(),
  /** How many distinct independent confirmations the record has. */
  confirmations: z.number().int().min(0).max(1000).default(0),
  /** How many times other records contradicted it. */
  contradictions: z.number().int().min(0).max(1000).default(0),
  /** Optional expiry (epoch ms) — records that go stale on purpose. */
  expiresAt: z.number().int().nonnegative().nullable().default(null),
  /** Quarantine reason, only when lifecycle = quarantined. */
  quarantineReason: z.string().max(600).nullable().default(null)
})
export type MemoryRecord = z.infer<typeof zMemoryRecord>

// ---------------------------------------------------------------------------
// Sanitizer findings and write decisions
// ---------------------------------------------------------------------------

/** Finding families the write-path screen reports. */
export const FINDING_FAMILIES = [
  'injection-marker',
  'imperative-burst',
  'conditional-trigger',
  'tool-invocation-payload',
  'exfiltration-shape',
  'secret-content',
  'pii-content'
] as const
export const zFindingFamily = z.enum(FINDING_FAMILIES)
export type FindingFamily = (typeof FINDING_FAMILIES)[number]

/** One screen finding. */
export const zScreenFinding = z.object({
  family: zFindingFamily,
  /** Matched phrase or detector id. */
  hit: z.string().min(1).max(200),
  /** Weight of this finding in [0,1]. */
  weight: z.number().min(0).max(1),
  /** Character span in the screened content, when textual. */
  span: z.object({ start: z.number().int().nonnegative(), length: z.number().int().positive() }).nullable().default(null)
})
export type ScreenFinding = z.infer<typeof zScreenFinding>

/** The write decision. */
export const WRITE_DECISIONS = ['accept', 'quarantine', 'reject'] as const
export const zWriteDecisionKind = z.enum(WRITE_DECISIONS)
export type WriteDecisionKind = (typeof WRITE_DECISIONS)[number]

export const zWriteDecision = z.object({
  kind: zWriteDecisionKind,
  /** Content after redaction (always set; identical to input when clean). */
  redactedContent: z.string().min(0).max(4400),
  findings: z.array(zScreenFinding).max(32),
  /** Risk score in [0,1]; quarantine above `quarantineAt`, reject above `rejectAt`. */
  risk: z.number().min(0).max(1),
  /** Human-readable explanation of the decision. */
  explanation: z.string().max(600)
})
export type WriteDecision = z.infer<typeof zWriteDecision>

// ---------------------------------------------------------------------------
// Events (the store's source of truth)
// ---------------------------------------------------------------------------

export const zMemoryEvent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('memory.written'),
    record: zMemoryRecord
  }),
  z.object({
    kind: z.literal('memory.quarantined'),
    recordId: z.string(),
    reason: z.string().max(600),
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('memory.retired'),
    recordId: z.string(),
    reason: z.string().max(600),
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('memory.purged'),
    recordId: z.string(),
    reason: z.string().max(600),
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('memory.patched'),
    oldRecordId: z.string(),
    newRecord: zMemoryRecord,
    byActor: z.string().max(160),
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('memory.confirmed'),
    recordId: z.string(),
    byProvenance: zProvenanceChain,
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('memory.contradicted'),
    recordId: z.string(),
    byRecordId: z.string(),
    note: z.string().max(400).default(''),
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('memory.recalled'),
    query: z.string().max(400),
    subject: z.string().max(120).nullable(),
    selected: z.array(z.string()).max(64),
    suppressed: z.array(z.string()).max(256),
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('memory.demoted'),
    recordId: z.string(),
    reason: z.string().max(600),
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('memory.rehabilitated'),
    recordId: z.string(),
    byActor: z.string().max(160),
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('poisoning.flagged'),
    recordId: z.string(),
    reasons: z.array(z.string().max(200)).max(12),
    severity: z.number().min(0).max(1),
    at: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('poisoning.purged'),
    recordId: z.string(),
    reason: z.string().max(600),
    cascade: z.array(z.string()).max(64),
    at: z.number().int().nonnegative()
  })
])
export type MemoryEvent = z.infer<typeof zMemoryEvent>

// ---------------------------------------------------------------------------
// Policy defaults
// ---------------------------------------------------------------------------

/** The default policy every knob of the memory layer can be tuned with. */
export const MEMORY_POLICY_DEFAULTS = {
  /** Records below this effective trust are never recalled without review. */
  trustFloor: 0.35,
  /** Half-life (ms) of unconfirmed memories in the trust decay model. */
  decayHalfLifeMs: 1000 * 60 * 60 * 24 * 30,
  /** Corroboration bonus per independent source (cap below). */
  corroborationBonus: 0.05,
  corroborationCap: 0.15,
  /** Contradiction penalty per hit (cap below). */
  contradictionPenalty: 0.1,
  contradictionCap: 0.3,
  /** Chain-length trust decay: each extra hop multiplies by this. */
  chainHopFactor: 0.85,
  /** Hard cap for incident-demoted records. */
  demotionCap: 0.2,
  /** Write-path thresholds. */
  quarantineAt: 0.45,
  rejectAt: 0.8,
  /** Behavioral drift threshold (L1 distance) that raises a suspicion. */
  behaviorDriftThreshold: 0.35,
  /** Similarity above which two records are considered the same claim. */
  sameClaimSimilarity: 0.72,
  /** How many days of behavioral history feed the baseline. */
  behaviorBaselineDays: 14
} as const

/** Inferred type of the policy table (all knobs overridable). */
export type MemoryPolicy = typeof MEMORY_POLICY_DEFAULTS

/** A citation: which memory records fed which output. */
export const zCitationLink = z.object({
  outputId: z.string().min(1).max(120),
  recordIds: z.array(z.string()).max(64),
  at: z.number().int().nonnegative()
})
export type CitationLink = z.infer<typeof zCitationLink>
