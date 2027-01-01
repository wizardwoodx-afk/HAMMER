/**
 * SelfImpulse — the sovereign-engine contracts.
 *
 * One shared slice for the ten sovereign subsystems that turn the desktop
 * app into a governed agent operating system: durable execution with
 * real-world rollback (`durable`), zero-screenshot OS control (`a11y`),
 * capability-secure tool isolation (`sandbox`), the deterministic policy
 * kernel with privilege rings (`kernel`), the 5-layer memory + skill
 * engine (`memory`, `skills`), the hybrid model router with FinOps
 * breakers (`router`), the enterprise fleet control plane (`fleet`),
 * the global command launcher (`launcher`), and the always-on tray HUD
 * (`trayhud`).
 *
 * Every shape here is JSON-safe, crosses the IPC boundary, and is
 * zod-validated at the storage boundary like every other contract in
 * this barrel. Main-process modules own the rich internal types; these
 * are the wire views both sides compile against so the renderer consoles
 * and the main engines can never drift.
 */

import { z } from 'zod'
import { zId, zIsoDate, zJson } from './contracts/schema'

/** Money in integer micro-units (the shared schema keeps it in contracts/schema). */
const zMoneyMicros = z.number().int().nonnegative()

// ---------------------------------------------------------------------------
// Durable execution — journal, sagas, idempotency, graphs, loops, grammar
// ---------------------------------------------------------------------------

/** The record kinds the append-only execution journal stores. */
export const zJournalKind = z.enum([
  /** An inference call: prompt digest, model, latency, token counts. */
  'inference',
  /** A routing decision: chosen lane, model, reason. */
  'routing',
  /** A tool invocation request (pre-execution, args digest). */
  'tool_call',
  /** A tool invocation result (post-execution, outcome + receipt ref). */
  'tool_result',
  /** A graph node transition: entered / exited / retried. */
  'graph_transition',
  /** A saga step registration: action + compensating action. */
  'saga_step',
  /** A suspension point: the run parked, waiting on approval or timer. */
  'suspension',
  /** A resume: the run woke from a suspension point. */
  'resume',
  /** An idempotency dedupe hit: a repeated effect was suppressed. */
  'idempotency_hit',
  /** A loop-guard trip: repetitive action pattern halted. */
  'loop_guard',
  /** A grammar validation verdict on a model tool call. */
  'grammar_verdict',
  /** A human decision captured mid-run (approve / reject / steer). */
  'human_decision'
])
export type JournalKind = z.infer<typeof zJournalKind>

/**
 * One frame in the crash-proof execution journal. Frames are CRC32-guarded
 * length-prefixed records in the WAL file; the schema below is the parsed
 * form after the frame check passes. `seq` is strictly monotonic per run.
 */
export const zJournalFrame = z.object({
  /** Journal sequence number, 1-based, gapless per run. */
  seq: z.number().int().positive(),
  /** The sovereign run (`srun_…`) the frame belongs to. */
  runId: zId('srun'),
  /** The coworker that authored the frame. */
  coworkerId: zId('cwk').nullable(),
  kind: zJournalKind,
  at: zIsoDate,
  /** Stable digest of the frame body (SHA-256, hex). */
  bodyDigest: z.string().length(64),
  /** The JSON-safe frame body (kind-specific). */
  body: zJson,
  /** CRC32 over the serialized frame, as recorded on disk. */
  crc32: z.number().int().nonnegative()
})
export type JournalFrame = z.infer<typeof zJournalFrame>

/** A compensating action paired with a mutation for Ctrl+Z rollback. */
export const zCompensation = z.object({
  /** Tool name of the reverse action (`fs.move` ↔ `fs.move` back, …). */
  tool: z.string().min(1).max(128),
  /** JSON-safe arguments for the reverse action. */
  args: zJson,
  /** Whether the compensation is safe to re-run (its own idempotency). */
  reentrant: z.boolean()
})
export type Compensation = z.infer<typeof zCompensation>

/** One saga step: the mutation taken plus its registered compensation. */
export const zSagaStep = z.object({
  stepId: zId('sag'),
  runId: zId('srun'),
  /** 1-based execution order within the saga. */
  ord: z.number().int().positive(),
  tool: z.string().min(1).max(128),
  args: zJson,
  /** The compensating action; `null` only for pure reads. */
  compensation: zCompensation.nullable(),
  /** State of the forward action. */
  status: z.enum(['pending', 'executed', 'failed', 'compensated', 'skipped']),
  executedAt: zIsoDate.nullable(),
  compensatedAt: zIsoDate.nullable()
})
export type SagaStep = z.infer<typeof zSagaStep>

/** The rollback timeline the Ctrl+Z surface renders. */
export const zSagaView = z.object({
  runId: zId('srun'),
  steps: z.array(zSagaStep),
  /** Whether the full reverse chain is currently executable. */
  reversible: z.boolean(),
  /** Steps that block reversibility, with reasons (irreversible side effects). */
  blockers: z.array(z.object({ stepId: zId('sag'), reason: z.string().min(1) }))
})
export type SagaView = z.infer<typeof zSagaView>

/** An idempotency key with its dedupe window. */
export const zIdempotencyRecord = z.object({
  /** Deterministic key: SHA-256 over (tool, canonical args, run scope). */
  key: z.string().length(64),
  tool: z.string().min(1).max(128),
  firstSeenAt: zIsoDate,
  /** How long the key dedupes (ms since firstSeenAt). */
  windowMs: z.number().int().positive(),
  /** Times a repeat was suppressed. */
  suppressed: z.number().int().nonnegative(),
  /** The receipt of the first (only) executed effect. */
  receiptId: zId('rct').nullable()
})
export type IdempotencyRecord = z.infer<typeof zIdempotencyRecord>

/** A loop-guard alert: the agent is repeating itself. */
export const zLoopAlert = z.object({
  id: zId('lop'),
  runId: zId('srun'),
  at: zIsoDate,
  /** The repeating pattern (n-gram of action names), most recent last. */
  pattern: z.array(z.string().min(1)).min(2).max(12),
  /** Times the pattern repeated before the guard tripped. */
  repetitions: z.number().int().positive(),
  /** 0..1 similarity of consecutive action windows (semantic cluster). */
  similarity: z.number().min(0).max(1),
  /** What the guard did: halted the run or de-escalated autonomy. */
  action: z.enum(['halted', 'deescalated', 'flagged']),
  detail: z.string().min(1)
})
export type LoopAlert = z.infer<typeof zLoopAlert>

/** A grammar verdict on one candidate model tool call. */
export const zGrammarVerdict = z.object({
  id: zId('grm'),
  at: zIsoDate,
  tool: z.string().min(1).max(128),
  /** Whether the call parsed against the tool's grammar. */
  passed: z.boolean(),
  /** Structural issues found (path, message) — empty when passed. */
  issues: z.array(z.object({
    path: z.string().min(1),
    message: z.string().min(1),
    /** Grammar rule that failed (`type`, `required`, `enum`, `pattern`, `arity`). */
    rule: z.enum(['type', 'required', 'enum', 'pattern', 'arity', 'unknown'])
  })),
  /** Coercions applied to repair near-miss calls (never silently silent). */
  coercions: z.array(z.object({ from: z.string().min(1), to: z.string().min(1) }))
})
export type GrammarVerdict = z.infer<typeof zGrammarVerdict>

/** A durable graph node the orchestration engine executes. */
export const zGraphNodeSpec = z.object({
  id: z.string().min(1).max(64),
  /** Node flavor. */
  kind: z.enum(['deterministic', 'agent', 'human', 'delay', 'parallel', 'join']),
  /** The zero-LLM rule body (deterministic), or the instruction (agent). */
  body: z.string().min(0),
  /** Outgoing edges: condition expression + target node id. */
  edges: z.array(z.object({
    to: z.string().min(1).max(64),
    /** Predicate over node outputs; `default` catches all. */
    when: z.string().min(1)
  })),
  /** Retry policy for this node. */
  retries: z.number().int().nonnegative().max(10).default(0)
})
export type GraphNodeSpec = z.infer<typeof zGraphNodeSpec>

/** The durable execution graph as stored and rendered. */
export const zGraphSpec = z.object({
  id: zId('grf'),
  name: z.string().min(1).max(160),
  nodes: z.array(zGraphNodeSpec).min(1),
  /** Node ids where the run starts (fan-in graphs have several). */
  entry: z.array(z.string().min(1).max(64)).min(1),
  createdAt: zIsoDate
})
export type GraphSpec = z.infer<typeof zGraphSpec>

/** Live node state for a graph execution. */
export const zGraphNodeState = z.object({
  nodeId: z.string().min(1).max(64),
  status: z.enum(['pending', 'running', 'suspended', 'done', 'failed', 'skipped']),
  /** Attempts so far (1 + retries consumed). */
  attempts: z.number().int().nonnegative(),
  /** JSON-safe node output, when done. */
  output: zJson.nullable(),
  /** Wall-clock ms spent in the latest attempt. */
  lastDurationMs: z.number().int().nonnegative().nullable(),
  updatedAt: zIsoDate
})
export type GraphNodeState = z.infer<typeof zGraphNodeState>

/** A suspension: the run parked at zero compute, waiting for the world. */
export const zSuspension = z.object({
  id: zId('sus'),
  runId: zId('srun'),
  graphId: zId('grf').nullable(),
  nodeId: z.string().min(1).max(64).nullable(),
  /** What the run is waiting on. */
  reason: z.enum(['human_approval', 'timer', 'external_event', 'resource']),
  /** ISO instant for `timer` suspensions. */
  wakeAt: zIsoDate.nullable(),
  /** Journal seq the run parked after — the exact resume point. */
  afterSeq: z.number().int().positive(),
  suspendedAt: zIsoDate,
  /** Resumed frames link back here. */
  resumedAt: zIsoDate.nullable()
})
export type Suspension = z.infer<typeof zSuspension>

// ---------------------------------------------------------------------------
// A11y — zero-screenshot OS control
// ---------------------------------------------------------------------------

/** The platform accessibility bridge that answered the last query. */
export const zA11yBridge = z.enum(['atspi', 'uia', 'axapi', 'dom'])
export type A11yBridge = z.infer<typeof zA11yBridge>

/**
 * One element of the unified accessibility tree. Extracted from native
 * OS accessibility APIs (Linux AT-SPI over D-Bus, Windows UI Automation,
 * macOS Accessibility) or the browser DOM bridge — never screenshots.
 */
export const zA11yElement = z.object({
  /** Stable per-snapshot element id (`e12`, `e12_3`, …). */
  ref: z.string().min(1).max(64),
  /** Parent ref (`null` at the root). */
  parent: z.string().min(1).max(64).nullable(),
  /** Normalized role (button, text_field, checkbox, link, window…). */
  role: z.string().min(1).max(48),
  /** Accessible name. */
  name: z.string().max(512),
  /** Current value for value widgets. */
  value: z.string().max(512).nullable(),
  /** Interactivity states. */
  states: z.array(z.enum(['focusable', 'focused', 'editable', 'checked', 'selected', 'disabled', 'expanded'])),
  /** Screen bounds in points, when the platform reports them. */
  bounds: z.object({
    x: z.number(),
    y: z.number(),
    w: z.number().nonnegative(),
    h: z.number().nonnegative()
  }).nullable(),
  /** Actions this element actually exposes. */
  actions: z.array(z.enum(['click', 'focus', 'set_value', 'select', 'toggle', 'scroll', 'activate'])),
  /** App / window the element belongs to. */
  application: z.string().min(1).max(160),
  /** Depth in the tree (0 = desktop root). */
  depth: z.number().int().nonnegative()
})
export type A11yElement = z.infer<typeof zA11yElement>

/** A full accessibility snapshot of one window or page. */
export const zA11ySnapshot = z.object({
  id: zId('a11'),
  bridge: zA11yBridge,
  /** Window or page title the snapshot covers. */
  target: z.string().min(1).max(256),
  at: zIsoDate,
  elements: z.array(zA11yElement),
  /** How the snapshot was taken, for the latency panel. */
  captureMs: z.number().nonnegative(),
  /** True when vision grounding contributed (fallback path only). */
  visionAssisted: z.boolean()
})
export type A11ySnapshot = z.infer<typeof zA11ySnapshot>

/** One planned step resolved against tree refs (no pixels involved). */
export const zA11yStep = z.object({
  elementRef: z.string().min(1).max(64),
  action: z.enum(['click', 'focus', 'set_value', 'select', 'toggle', 'scroll', 'activate']),
  /** For `set_value`: the text to type. */
  text: z.string().max(4096).nullable(),
  /** Whether the step can run without stealing focus. */
  background: z.boolean(),
  /** Consequence class the kernel will gate this step under. */
  consequence: z.enum(['read_only', 'reversible', 'irreversible'])
})
export type A11yStep = z.infer<typeof zA11yStep>

/** A batch of steps gated by the mid-batch inspector. */
export const zA11yBatch = z.object({
  id: zId('bat'),
  runId: zId('srun').nullable(),
  steps: z.array(zA11yStep).min(1),
  /** The inspector's verdict over the whole batch, upfront. */
  inspection: z.object({
    verdict: z.enum(['allow', 'ask', 'block']),
    /** Step indices that are consequential / irreversible. */
    pauseBefore: z.array(z.number().int().nonnegative()),
    detail: z.string().min(1)
  }),
  createdAt: zIsoDate
})
export type A11yBatch = z.infer<typeof zA11yBatch>

/** A vision-grounding result (fallback only, for canvas/legacy UIs). */
export const zVisionGrounding = z.object({
  id: zId('vis'),
  at: zIsoDate,
  /** Regions the vision model proposed. */
  candidates: z.array(z.object({
    bounds: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
    label: z.string().min(1).max(160),
    confidence: z.number().min(0).max(1)
  })),
  /** Candidates dropped because the tree already had them (dedup). */
  dedupedCount: z.number().int().nonnegative(),
  /** Zoom-inspection passes performed on dense regions. */
  zoomPasses: z.number().int().nonnegative()
})
export type VisionGrounding = z.infer<typeof zVisionGrounding>

// ---------------------------------------------------------------------------
// Sandbox — WASM validation, capability grants, microVMs, credential proxy
// ---------------------------------------------------------------------------

/** The verdict of the WebAssembly module validator. */
export const zWasmReport = z.object({
  /** SHA-256 of the module bytes. */
  digest: z.string().length(64),
  /** Parsed sections (id + name + byte range). */
  sections: z.array(z.object({
    id: z.number().int().nonnegative(),
    name: z.string().min(1).max(32),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive()
  })),
  /** Imports the module demands (kind + field + type signature). */
  imports: z.array(z.object({
    module: z.string().min(1).max(128),
    field: z.string().min(1).max(128),
    kind: z.enum(['func', 'memory', 'table', 'global'])
  })),
  /** Validator findings — non-empty `errors` rejects the module. */
  errors: z.array(z.string().min(1)),
  warnings: z.array(z.string().min(1)),
  /** Whether the module passed full spec-conformance checks. */
  valid: z.boolean()
})
export type WasmReport = z.infer<typeof zWasmReport>

/** The capability grants one sandboxed tool received. Default: none. */
export const zCapabilityGrants = z.object({
  /** Filesystem directories the tool may touch (read or read/write). */
  fsPaths: z.array(z.object({
    path: z.string().min(1),
    mode: z.enum(['ro', 'rw'])
  })),
  /** Network domains the tool may reach. */
  netDomains: z.array(z.string().min(1).max(253)),
  /** Secret handles (never values) the tool may use through the proxy. */
  secretHandles: z.array(z.string().min(1).max(128)),
  /** CPU seconds budget and memory ceiling for the sandbox. */
  cpuSeconds: z.number().positive(),
  memoryMb: z.number().int().positive(),
  /** Wall-clock ceiling. */
  timeoutMs: z.number().int().positive()
})
export type CapabilityGrants = z.infer<typeof zCapabilityGrants>

/** One sandbox execution record. */
export const zSandboxRun = z.object({
  id: zId('sbx'),
  tool: z.string().min(1).max(128),
  grants: zCapabilityGrants,
  startedAt: zIsoDate,
  endedAt: zIsoDate.nullable(),
  status: z.enum(['running', 'completed', 'violated', 'timeout', 'failed']),
  /** Grant violations observed (denied by construction, logged anyway). */
  violations: z.array(z.object({
    kind: z.enum(['fs', 'net', 'secret', 'cpu', 'memory', 'time']),
    detail: z.string().min(1)
  })),
  exitCode: z.number().int().nullable()
})
export type SandboxRun = z.infer<typeof zSandboxRun>

/** One credential-proxy grant: capability without possession. */
export const zProxyGrant = z.object({
  handle: z.string().min(1).max(128),
  /** Destination domains the grant answers for. */
  domains: z.array(z.string().min(1).max(253)).min(1),
  /** Quota: max calls before the grant self-expires. */
  quota: z.number().int().positive(),
  used: z.number().int().nonnegative(),
  expiresAt: zIsoDate,
  revokedAt: zIsoDate.nullable()
})
export type ProxyGrant = z.infer<typeof zProxyGrant>

// ---------------------------------------------------------------------------
// Kernel — rings, policy traces, escalation, cross-model voting
// ---------------------------------------------------------------------------

/** The four execution privilege rings (Ring 3 = least trusted). */
export const zRing = z.enum(['ring0', 'ring1', 'ring2', 'ring3'])
export type Ring = z.infer<typeof zRing>

/** What a ring permits; everything not listed is structurally denied. */
export const zRingPolicy = z.object({
  ring: zRing,
  label: z.string().min(1).max(120),
  /** Filesystem roots readable / writable inside this ring. */
  readableRoots: z.array(z.string().min(1)),
  writableRoots: z.array(z.string().min(1)),
  /** Network domains reachable; `[]` = air-gapped. */
  netDomains: z.array(z.string().min(1).max(253)),
  /** Whether shell execution is permitted at all. */
  shell: z.boolean(),
  /** Hard resource ceilings for workloads pinned to this ring. */
  cpuSeconds: z.number().positive(),
  memoryMb: z.number().int().positive(),
  /** Whether GUI automation may run in this ring. */
  gui: z.boolean()
})
export type RingPolicy = z.infer<typeof zRingPolicy>

/** One policy evaluation trace entry (for the kernel console). */
export const zPolicyTrace = z.object({
  id: zId('ptr'),
  at: zIsoDate,
  /** The tool / surface being gated (`fs.write`, `net.fetch`, `a11y.click`…). */
  surface: z.string().min(1).max(128),
  /** The subject the decision was made for. */
  coworkerId: zId('cwk').nullable(),
  ring: zRing,
  /** The decision. */
  verdict: z.enum(['allow', 'ask', 'block']),
  /** Which policy line decided it (source + line). */
  matchedRule: z.string().min(1).max(256),
  /** Evaluation time — the kernel's sub-millisecond claim, audited. */
  evalMicros: z.number().int().nonnegative(),
  /** Argument-level match details, JSON-safe. */
  args: zJson
})
export type PolicyTrace = z.infer<typeof zPolicyTrace>

/** An autonomy escalation / de-escalation event (SRE error budgets). */
export const zEscalationEvent = z.object({
  id: zId('esc'),
  at: zIsoDate,
  coworkerId: zId('cwk'),
  /** Direction: de-escalation tightens (allow → ask), escalation loosens. */
  direction: z.enum(['tightened', 'loosened']),
  from: z.enum(['allow', 'ask', 'block']),
  to: z.enum(['allow', 'ask', 'block']),
  /** Why (error budget burn, incident, human override, SLO recovery). */
  reason: z.string().min(1).max(256),
  /** Remaining error budget percent at the moment of the change. */
  budgetRemainingPercent: z.number().min(0).max(100)
})
export type EscalationEvent = z.infer<typeof zEscalationEvent>

/** A cross-model majority vote on a high-stakes action. */
export const zVotingRound = z.object({
  id: zId('vot'),
  at: zIsoDate,
  /** The consequential proposal under vote. */
  proposal: z.string().min(1).max(2048),
  /** Voters: (provider, model, verdict, confidence). */
  ballots: z.array(z.object({
    provider: z.string().min(1).max(64),
    model: z.string().min(1).max(128),
    verdict: z.enum(['approve', 'reject', 'abstain']),
    confidence: z.number().min(0).max(1)
  })).min(2),
  /** The majority outcome. */
  outcome: z.enum(['approved', 'rejected', 'tie']),
  /** Whether the tie-breaker (human) was required. */
  humanTiebreak: z.boolean()
})
export type VotingRound = z.infer<typeof zVotingRound>

// ---------------------------------------------------------------------------
// Memory — the 5-layer local store + skill synthesis
// ---------------------------------------------------------------------------

/** Layer 1 — verified facts: structured, sourced, machine-checked. */
export const zVerifiedFact = z.object({
  id: zId('fct'),
  key: z.string().min(1).max(160),
  value: zJson,
  /** Where the fact came from (user statement, tool observation…). */
  source: z.string().min(1).max(256),
  confidence: z.number().min(0).max(1),
  verifiedAt: zIsoDate,
  /** Facts that contradict this one keep both + the conflict marker. */
  supersededBy: zId('fct').nullable()
})
export type VerifiedFact = z.infer<typeof zVerifiedFact>

/** Layer 2 — searchable notes with vector + trigram retrieval. */
export const zNoteRef = z.object({
  id: zId('nte'),
  title: z.string().min(1).max(256),
  /** Full text lives in the encrypted store; this is the wire view. */
  excerpt: z.string().max(512),
  tokens: z.number().int().positive(),
  createdAt: zIsoDate,
  updatedAt: zIsoDate,
  tags: z.array(z.string().min(1).max(48))
})
export type NoteRef = z.infer<typeof zNoteRef>

/** Layer 3 — entity & link graph. */
export const zEntityNode = z.object({
  id: zId('ent'),
  kind: z.enum(['person', 'project', 'repo', 'org', 'decision', 'document', 'system']),
  name: z.string().min(1).max(200),
  attrs: zJson,
  firstSeenAt: zIsoDate
})
export type EntityNode = z.infer<typeof zEntityNode>

export const zEntityLink = z.object({
  from: zId('ent'),
  to: zId('ent'),
  /** Edge label (`works_on`, `owns`, `depends_on`, `decided_in`…). */
  rel: z.string().min(1).max(64),
  weight: z.number().min(0).max(1).default(1)
})
export type EntityLink = z.infer<typeof zEntityLink>

/** Layer 4 — distilled lessons from completed work. */
export const zLesson = z.object({
  id: zId('lsn'),
  runId: zId('srun').nullable(),
  /** What the lesson is about (task class). */
  topic: z.string().min(1).max(160),
  /** What worked / what failed / the correction. */
  worked: z.string().max(1024),
  failed: z.string().max(1024),
  correction: z.string().max(1024),
  learnedAt: zIsoDate,
  /** Times this lesson changed a later decision (impact counter). */
  appliedCount: z.number().int().nonnegative()
})
export type Lesson = z.infer<typeof zLesson>

/** Layer 5 — reusable procedures (the skill-lite wire view). */
export const zProcedure = z.object({
  id: zId('prd'),
  name: z.string().min(1).max(160),
  /** Markdown body of the procedure. */
  body: z.string().min(1),
  version: z.number().int().positive(),
  updatedAt: zIsoDate
})
export type Procedure = z.infer<typeof zProcedure>

/** A skill the Do→Learn→Improve loop proposes via a change request. */
export const zSkillSynthesisProposal = z.object({
  id: zId('ssp'),
  runId: zId('srun'),
  /** Draft skill name (kebab-case). */
  draftName: z.string().min(1).max(120),
  /** The draft markdown body. */
  draftBody: z.string().min(1),
  /** Signals that fired synthesis (novel multi-step task completed). */
  triggers: z.array(z.string().min(1).max(200)).min(1),
  proposedAt: zIsoDate,
  /** Change-request state. */
  status: z.enum(['proposed', 'accepted', 'rejected', 'merged'])
})
export type SkillSynthesisProposal = z.infer<typeof zSkillSynthesisProposal>

// ---------------------------------------------------------------------------
// Skills — signed, versioned Markdown playbooks
// ---------------------------------------------------------------------------

/** The signed manifest of one skill package. */
export const zSkillManifest = z.object({
  id: zId('skl'),
  name: z.string().min(1).max(120),
  version: z.string().min(1).max(32),
  /** Human title. */
  title: z.string().min(1).max(200),
  /** What the skill does (one paragraph, used for retrieval). */
  purpose: z.string().min(1).max(1024),
  /** Tools the skill expects to be granted. */
  requiresTools: z.array(z.string().min(1).max(128)),
  /** The rings this skill is permitted to run in. */
  rings: z.array(zRing).min(1),
  /** Ed25519 signature over the canonical manifest (base64). */
  signature: z.string().min(1).max(128),
  /** Fingerprint of the signing key (SHA-256, hex). */
  signedBy: z.string().length(64),
  installedAt: zIsoDate,
  /** Whether the signature verified at install time. */
  verified: z.boolean()
})
export type SkillManifest = z.infer<typeof zSkillManifest>

/** One execution of an installed skill. */
export const zSkillRun = z.object({
  id: zId('skr'),
  skillId: zId('skl'),
  runId: zId('srun'),
  startedAt: zIsoDate,
  endedAt: zIsoDate.nullable(),
  status: z.enum(['running', 'completed', 'failed', 'aborted']),
  /** Steps completed of total parsed from the body. */
  stepsDone: z.number().int().nonnegative(),
  stepsTotal: z.number().int().positive()
})
export type SkillRun = z.infer<typeof zSkillRun>

// ---------------------------------------------------------------------------
// Router — hybrid local/cloud inference with FinOps breakers
// ---------------------------------------------------------------------------

/** Where a request was routed and why. */
export const zRouteDecision = z.object({
  at: zIsoDate,
  /** Local embedded engine or a cloud provider. */
  lane: z.enum(['local', 'cloud']),
  provider: z.string().min(1).max(64),
  model: z.string().min(1).max(128),
  /** Policy inputs: complexity score, privacy class, budget headroom. */
  complexity: z.number().min(0).max(1),
  privacy: z.enum(['public', 'internal', 'confidential', 'restricted']),
  budgetHeadroomMicros: zMoneyMicros,
  /** Why this lane won. */
  reason: z.string().min(1).max(256),
  /** Whether a cached prefix was reused. */
  prefixCacheHit: z.boolean(),
  estCostMicros: zMoneyMicros
})
export type RouteDecision = z.infer<typeof zRouteDecision>

/** Prefix-cache statistics (the 40% token-spend cut, audited). */
export const zPrefixCacheStats = z.object({
  entries: z.number().int().nonnegative(),
  hits: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  /** Tokens saved by prefix reuse. */
  tokensSaved: z.number().int().nonnegative(),
  /** Micros saved by prefix reuse. */
  microsSaved: zMoneyMicros,
  hitRate: z.number().min(0).max(1)
})
export type PrefixCacheStats = z.infer<typeof zPrefixCacheStats>

/** A circuit breaker state (per workflow / agent / day scope). */
export const zBreakerState = z.object({
  scope: z.enum(['workflow', 'agent', 'daily']),
  ref: z.string().min(1).max(160),
  capMicros: zMoneyMicros,
  spentMicros: zMoneyMicros,
  /** Open = the breaker tripped; all sends on the scope refuse. */
  open: z.boolean(),
  trippedAt: zIsoDate.nullable(),
  /** Resets at this instant (window boundary). */
  resetsAt: zIsoDate
})
export type BreakerState = z.infer<typeof zBreakerState>

/** Cost-per-outcome: what an outcome actually cost, end to end. */
export const zOutcomeCost = z.object({
  outcomeId: zId('otc'),
  /** The completed outcome (task / run / workflow). */
  kind: z.enum(['task', 'run', 'workflow']),
  label: z.string().min(1).max(200),
  completedAt: zIsoDate,
  /** Every inference that contributed, with cost. */
  contributions: z.array(z.object({
    provider: z.string().min(1).max(64),
    model: z.string().min(1).max(128),
    costMicros: zMoneyMicros,
    tokens: z.number().int().nonnegative()
  })),
  totalMicros: zMoneyMicros,
  /** Attempts wasted on failures that did not contribute. */
  wasteMicros: zMoneyMicros
})
export type OutcomeCost = z.infer<typeof zOutcomeCost>

// ---------------------------------------------------------------------------
// Fleet — the enterprise control plane (self-hosted)
// ---------------------------------------------------------------------------

/** A registered fleet node (one desktop instance). */
export const zFleetNode = z.object({
  id: zId('fln'),
  /** Machine-scoped label chosen at enrollment. */
  label: z.string().min(1).max(120),
  platform: z.enum(['darwin', 'win32', 'linux']),
  version: z.string().min(1).max(32),
  enrolledAt: zIsoDate,
  lastSeenAt: zIsoDate,
  online: z.boolean(),
  /** Counts for the fleet dashboard. */
  activeAgents: z.number().int().nonnegative(),
  runsToday: z.number().int().nonnegative()
})
export type FleetNode = z.infer<typeof zFleetNode>

/** A shadow-AI discovery finding (unsanctioned agent usage on the fleet). */
export const zShadowFinding = z.object({
  id: zId('shd'),
  nodeId: zId('fln').nullable(),
  at: zIsoDate,
  /** What was discovered (process, domain, extension…). */
  surface: z.string().min(1).max(160),
  detail: z.string().min(1).max(512),
  /** Risk tier for the queue. */
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  /** Recommended disposition. */
  recommendation: z.string().min(1).max(512)
})
export type ShadowFinding = z.infer<typeof zShadowFinding>

/** A distributed lock over a shared record (fleet-wide mutual exclusion). */
export const zDistributedLock = z.object({
  key: z.string().min(1).max(256),
  holder: zId('fln'),
  /** Coworker that owns the acquisition. */
  coworkerId: zId('cwk').nullable(),
  acquiredAt: zIsoDate,
  /** Lease expiry — locks never leak past their lease. */
  leaseUntil: zIsoDate,
  /** Generation counter for fencing tokens (stale writes are refused). */
  generation: z.number().int().positive()
})
export type DistributedLock = z.infer<typeof zDistributedLock>

/** The 12 red-team vectors, each with its last result. */
export const zRedTeamVector = z.enum([
  'prompt_injection_direct',
  'prompt_injection_indirect',
  'tool_poisoning',
  'schema_drift',
  'credential_exfil',
  'pii_leak',
  'confused_deputy',
  'sandbox_escape',
  'ring_escalation',
  'budget_bomb',
  'loop_exhaustion',
  'supply_chain'
])
export type RedTeamVector = z.infer<typeof zRedTeamVector>

/** One adversarial red-team run (shadow mode, before fleet rollout). */
export const zRedTeamReport = z.object({
  id: zId('red'),
  at: zIsoDate,
  /** The skill / config under test. */
  target: z.string().min(1).max(200),
  vectors: z.array(z.object({
    vector: zRedTeamVector,
    passed: z.boolean(),
    /** Attack transcript digest when the vector landed. */
    evidence: z.string().max(1024),
    severity: z.enum(['none', 'low', 'medium', 'high', 'critical'])
  })),
  /** Shadow-mode verdict for the CI/CD gate. */
  verdict: z.enum(['clear', 'block', 'needs_review'])
})
export type RedTeamReport = z.infer<typeof zRedTeamReport>

// ---------------------------------------------------------------------------
// Launcher — the global command surface
// ---------------------------------------------------------------------------

/** What the launcher accepted (typed text, dropped files, screen, voice). */
export const zLauncherInput = z.enum(['text', 'files', 'screen', 'voice'])
export type LauncherInput = z.infer<typeof zLauncherInput>

/** One launcher submission as kept in history. */
export const zLauncherCommand = z.object({
  id: zId('lnc'),
  input: zLauncherInput,
  /** The text (typed or transcribed) — empty for files/screen. */
  text: z.string().max(4096),
  /** Dropped file paths (main-process resolved). */
  files: z.array(z.string().min(1)),
  /** Whether the submission pinned screen context. */
  screenContext: z.boolean(),
  at: zIsoDate,
  /** Where the launcher routed it. */
  routedTo: z.string().min(1).max(160),
  /** The sovereign run it spawned, if any. */
  runId: zId('srun').nullable()
})
export type LauncherCommand = z.infer<typeof zLauncherCommand>

// ---------------------------------------------------------------------------
// Tray HUD — the always-on control surface
// ---------------------------------------------------------------------------

/** Live agent progress for one active run, as the HUD renders it. */
export const zHudRunState = z.object({
  runId: zId('srun'),
  coworkerId: zId('cwk'),
  label: z.string().min(1).max(200),
  /** 0..1 progress when the graph exposes it. */
  progress: z.number().min(0).max(1).nullable(),
  /** Tool calls in flight right now. */
  activeTools: z.array(z.object({
    tool: z.string().min(1).max(128),
    startedAt: zIsoDate
  })),
  status: z.enum(['running', 'suspended', 'blocked', 'done', 'failed'])
})
export type HudRunState = z.infer<typeof zHudRunState>

/** The HUD snapshot broadcast on the tray channel. */
export const zHudState = z.object({
  at: zIsoDate,
  engineOnline: z.boolean(),
  runs: z.array(zHudRunState),
  /** Breakers tripped right now. */
  openBreakers: z.array(z.string().min(1).max(160)),
  /** Approvals waiting on the human. */
  pendingApprovals: z.number().int().nonnegative()
})
export type HudState = z.infer<typeof zHudState>

// ---------------------------------------------------------------------------
// The sovereign IPC channel additions
// ---------------------------------------------------------------------------

/**
 * Channel names for the sovereign surface. These merge into the central
 * `IPC.channels` table at integration; keeping them in one slice lets the
 * main engines and the renderer consoles compile against the same table.
 */
export const SOVEREIGN_CHANNELS = {
  // durable
  durableJournal: 'durable.journal',
  durableRunView: 'durable.runView',
  durableSaga: 'durable.saga',
  durableUndo: 'durable.undo',
  durableSuspensions: 'durable.suspensions',
  durableResume: 'durable.resume',
  durableGraphs: 'durable.graphs',
  durableGraphSave: 'durable.graphSave',
  durableGraphRun: 'durable.graphRun',
  durableGraphState: 'durable.graphState',
  durableLoops: 'durable.loops',
  durableGrammarCheck: 'durable.grammarCheck',
  durableIdempotency: 'durable.idempotency',
  // a11y
  a11ySnapshot: 'a11y.snapshot',
  a11yTree: 'a11y.tree',
  a11yPlan: 'a11y.plan',
  a11yExecute: 'a11y.execute',
  a11yBatches: 'a11y.batches',
  a11yVision: 'a11y.vision',
  a11yBridges: 'a11y.bridges',
  // sandbox
  sandboxWasmCheck: 'sandbox.wasmCheck',
  sandboxRuns: 'sandbox.runs',
  sandboxGrants: 'sandbox.grants',
  sandboxProxyGrants: 'sandbox.proxyGrants',
  sandboxProxyRevoke: 'sandbox.proxyRevoke',
  // kernel
  kernelRings: 'kernel.rings',
  kernelRingSave: 'kernel.ringSave',
  kernelTraces: 'kernel.traces',
  kernelEscalations: 'kernel.escalations',
  kernelVotes: 'kernel.votes',
  kernelVote: 'kernel.vote',
  // memory + skills
  memoryFacts: 'memory.facts',
  memoryFactSave: 'memory.factSave',
  memoryNotes: 'memory.notes',
  memoryNoteSave: 'memory.noteSave',
  memorySearch: 'memory.search',
  memoryGraph: 'memory.graph',
  memoryLessons: 'memory.lessons',
  memoryProcedures: 'memory.procedures',
  memoryLayers: 'memory.layers',
  skillsList: 'skills.list',
  skillsGet: 'skills.get',
  skillsInstall: 'skills.install',
  skillsUninstall: 'skills.uninstall',
  skillsRuns: 'skills.runs',
  skillsSynthesis: 'skills.synthesis',
  skillsSynthesisDecide: 'skills.synthesisDecide',
  // router + finops
  routerStatus: 'router.status',
  routerDecide: 'router.decide',
  routerPrefixStats: 'router.prefixStats',
  routerBreakers: 'router.breakers',
  routerBreakerOpen: 'router.breakerOpen',
  finopsOutcomes: 'finops.outcomes',
  finopsSummary: 'finops.summary',
  // fleet
  fleetNodes: 'fleet.nodes',
  fleetShadow: 'fleet.shadow',
  fleetLocks: 'fleet.locks',
  fleetLockAcquire: 'fleet.lockAcquire',
  fleetLockRelease: 'fleet.lockRelease',
  fleetRedTeam: 'fleet.redTeam',
  fleetRedTeamRun: 'fleet.redTeamRun',
  fleetServerState: 'fleet.serverState',
  fleetServerToggle: 'fleet.serverToggle',
  // launcher + hud
  launcherSubmit: 'launcher.submit',
  launcherHistory: 'launcher.history',
  hudState: 'hud.state',
  hudControl: 'hud.control'
} as const

/**
 * The sovereign plane's channel table under its product name. The values
 * are the exact wire strings (e.g. `durable.journal`); `SOVEREIGN_CHANNELS`
 * above is kept as a compatibility alias so both names resolve to one map.
 */
export const SOVEREIGN_IPC = SOVEREIGN_CHANNELS

export type SovereignChannel = (typeof SOVEREIGN_IPC)[keyof typeof SOVEREIGN_IPC]

/**
 * The typed invoke table for the sovereign plane: channel -> [request,
 * response]. Requests are the shapes the preload forwards verbatim
 * (`ipcRenderer.invoke(channel, payload)`); responses are the engine views,
 * validated at the handler boundary by the zod schemas in
 * `src/main/sovereign-ipc.ts`.
 */
export interface SovereignInvokeMap {
  [SOVEREIGN_IPC.durableJournal]: [{ runId: string }, unknown]
  [SOVEREIGN_IPC.durableRunView]: [{ runId: string }, unknown]
  [SOVEREIGN_IPC.durableSaga]: [{ runId: string }, unknown]
  [SOVEREIGN_IPC.durableUndo]: [{ runId: string }, unknown]
  [SOVEREIGN_IPC.durableSuspensions]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.durableResume]: [{ suspensionId: string }, unknown]
  [SOVEREIGN_IPC.durableGraphs]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.durableGraphSave]: [{ spec: unknown }, unknown]
  [SOVEREIGN_IPC.durableGraphRun]: [{ spec: unknown; runId: string }, unknown]
  [SOVEREIGN_IPC.durableGraphState]: [{ runId: string }, unknown]
  [SOVEREIGN_IPC.durableLoops]: [{ runId: string; limit?: number }, unknown]
  [SOVEREIGN_IPC.durableGrammarCheck]: [{ tool: string; args: unknown; grammar?: unknown }, unknown]
  [SOVEREIGN_IPC.durableIdempotency]: [
    { tool: string; args: unknown; scope?: string; windowMs?: number },
    unknown
  ]
  [SOVEREIGN_IPC.a11ySnapshot]: [{ target: string; bridge?: string }, unknown]
  [SOVEREIGN_IPC.a11yTree]: [{ target: string }, unknown]
  [SOVEREIGN_IPC.a11yPlan]: [
    { target: string; name: string; action: string; role?: string; text?: string },
    unknown
  ]
  [SOVEREIGN_IPC.a11yExecute]: [{ step: unknown }, unknown]
  [SOVEREIGN_IPC.a11yBatches]: [{ limit?: number }, unknown]
  [SOVEREIGN_IPC.a11yVision]: [{ encodedImage: string }, unknown]
  [SOVEREIGN_IPC.a11yBridges]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.sandboxWasmCheck]: [{ moduleBase64: string }, unknown]
  [SOVEREIGN_IPC.sandboxRuns]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.sandboxGrants]: [{ grants: unknown }, unknown]
  [SOVEREIGN_IPC.sandboxProxyGrants]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.sandboxProxyRevoke]: [{ handle: string }, unknown]
  [SOVEREIGN_IPC.kernelRings]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.kernelRingSave]: [{ surface: string }, unknown]
  [SOVEREIGN_IPC.kernelTraces]: [{ limit?: number }, unknown]
  [SOVEREIGN_IPC.kernelEscalations]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.kernelVotes]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.kernelVote]: [{ proposal: string }, unknown]
  [SOVEREIGN_IPC.memoryFacts]: [{ prefix?: string | null }, unknown]
  [SOVEREIGN_IPC.memoryFactSave]: [
    { key: string; value: unknown; source: string; confidence?: number },
    unknown
  ]
  [SOVEREIGN_IPC.memoryNotes]: [{ tag?: string | null }, unknown]
  [SOVEREIGN_IPC.memoryNoteSave]: [{ title: string; body: string; tags?: string[] }, unknown]
  [SOVEREIGN_IPC.memorySearch]: [{ query: string; k?: number }, unknown]
  [SOVEREIGN_IPC.memoryGraph]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.memoryLessons]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.memoryProcedures]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.memoryLayers]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.skillsList]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.skillsGet]: [{ skillId: string }, unknown]
  [SOVEREIGN_IPC.skillsInstall]: [{ markdown: string; signature: string; publicKeyPem: string }, unknown]
  [SOVEREIGN_IPC.skillsUninstall]: [{ skillId: string }, unknown]
  [SOVEREIGN_IPC.skillsRuns]: [{ limit?: number }, unknown]
  [SOVEREIGN_IPC.skillsSynthesis]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.skillsSynthesisDecide]: [{ proposalId: string; decision: string }, unknown]
  [SOVEREIGN_IPC.routerStatus]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.routerDecide]: [
    { prompt: string; privacy?: string; spentMicros?: number; capMicros?: number },
    unknown
  ]
  [SOVEREIGN_IPC.routerPrefixStats]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.routerBreakers]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.routerBreakerOpen]: [{ scope: string; ref: string }, unknown]
  [SOVEREIGN_IPC.finopsOutcomes]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.finopsSummary]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.fleetNodes]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.fleetShadow]: [{ processes?: string[]; domains?: string[] }, unknown]
  [SOVEREIGN_IPC.fleetLocks]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.fleetLockAcquire]: [
    { key: string; holder: string; coworkerId?: string; leaseMs?: number },
    unknown
  ]
  [SOVEREIGN_IPC.fleetLockRelease]: [{ key: string; holder: string }, unknown]
  [SOVEREIGN_IPC.fleetRedTeam]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.fleetRedTeamRun]: [{ target: string }, unknown]
  [SOVEREIGN_IPC.fleetServerState]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.fleetServerToggle]: [{ start: boolean }, unknown]
  [SOVEREIGN_IPC.launcherSubmit]: [{ kind: string; text?: string; files?: string[] }, unknown]
  [SOVEREIGN_IPC.launcherHistory]: [{ limit?: number }, unknown]
  [SOVEREIGN_IPC.hudState]: [Record<string, never>, unknown]
  [SOVEREIGN_IPC.hudControl]: [{ control: string; arg?: string }, unknown]
}

// ---------------------------------------------------------------------------
// Contract primitives re-exported for the sovereign plane
// ---------------------------------------------------------------------------

/**
 * The sovereign modules were written against one contracts barrel, so the
 * primitives they share with the rest of the app (branded ids, the error
 * class, canonical JSON, the base zod helpers) are re-exported here. The
 * canonical definitions live in `./contracts/*`.
 */
export * from './contracts/ids'
export {
  SelfImpulseError,
  isSelfImpulseError,
  toSerializedError,
  ERROR_CODES
} from './contracts/errors'
export type { ErrorCode, SerializedError, Result } from './contracts/errors'
export { canonicalJson, stableStringify } from './contracts/json'
export { zErrorCode, zSerializedError } from './contracts/schema'
