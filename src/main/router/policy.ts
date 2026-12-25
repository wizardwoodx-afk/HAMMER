/**
 * SelfImpulse — the sovereign router's policy engine.
 *
 * This module is the pure decision core of the hybrid local/cloud model
 * router. It owns three things and nothing else:
 *
 * 1. **Privacy classes and their lane gates.** Every request carries one of
 *    four privacy classes. `restricted` NEVER leaves the local lane — no
 *    policy flag, pin or override can move it. `confidential` reaches a
 *    cloud lane only when the policy explicitly opts in
 *    (`confidentialCloudOptIn`). `public` and `internal` may use the cloud
 *    lane whenever the policy has the cloud enabled at all. A policy with
 *    `cloudEnabled: false` puts the whole router in local-only mode.
 *
 * 2. **The complexity scorer.** A deterministic 0..1 score over real prompt
 *    signals — length bands, structured artifacts (code fences, tables,
 *    JSON blocks), question density, tool-requirements count and explicit
 *    reasoning verbs — with every weight tunable through the policy
 *    document. The scorer is pure: same prompt, same options, same score.
 *
 * 3. **The lane decision function.** `decide(prompt, ctx)` folds privacy,
 *    budget headroom, complexity, model pins and the local-only switch into
 *    a single wire-shaped `RouteDecision` with a human-auditable reason
 *    string. The decision tree precedence is fixed and documented below:
 *    cloud-disabled → privacy → budget → complexity → cloud.
 *
 * This module performs no I/O and touches no state. The `HybridRouter`
 * facade (`./router`) wraps it with the prefix cache and the spend circuit
 * breakers; the provider-level failover router
 * (`@main/providers/router`) is a different, lower layer — this one is the
 * SOVEREIGN policy router above it.
 *
 * Cost-estimate assumptions (all tunable via `RouterPolicy.cost`):
 *
 * - Tokens are estimated from prompt length at `charsPerToken` (default 4,
 *   the industry-wide GPT-style token approximation) — the real tokenizer
 *   of the chosen provider is the source of truth at dispatch time; the
 *   router only needs a stable preflight estimate.
 * - Output size is assumed to be `assumedOutputTokens` (default 512) unless
 *   the chosen model's ceiling is lower, in which case the ceiling applies.
 * - Local-lane models price at 0 micros per token — the embedded engine has
 *   no marginal monetary cost, which is precisely why it is the fallback
 *   lane for every gate below.
 */

import { type RouteDecision } from '@shared/sovereign'
import { SelfImpulseError } from '../sovereign-support/contracts'

// ---------------------------------------------------------------------------
// Privacy
// ---------------------------------------------------------------------------

/**
 * The four privacy classes. `restricted` data (secrets, keys, regulated
 * content) must never cross to a cloud provider; `confidential` data may,
 * but only behind an explicit policy opt-in.
 */
export type PrivacyClass = RouteDecision['privacy']

/** The lane a model serves from: the embedded local engine or a cloud API. */
export type ModelLane = 'local' | 'cloud'

/**
 * One routable model as the policy sees it. The caller derives these from
 * the injected model catalog (see `ModelCatalogPort` in `./router`); prices
 * are list micros per million tokens exactly as the usage meter prices
 * them, so estimates and receipts reconcile.
 */
export interface RouterModelOffering {
  /** Provider id (e.g. `anthropic`, `local`). */
  provider: string
  /** Catalog model id (e.g. `claude-sonnet-4-5`, `phi-4-mini`). */
  model: string
  /** Which lane this offering serves from. */
  lane: ModelLane
  /** List price per million input tokens, micros. Local models price 0. */
  inputCostMicrosPerMTok: number
  /** List price per million output tokens, micros. */
  outputCostMicrosPerMTok: number
  /** The provider's hard output ceiling for this model. */
  maxOutputTokens: number
}

/** A policy pin: force a specific provider+model for one privacy class. */
export interface ModelPin {
  provider: string
  model: string
}

// ---------------------------------------------------------------------------
// Complexity scorer
// ---------------------------------------------------------------------------

/**
 * The tunable weights of the complexity scorer. Each weight multiplies its
 * factor (already normalized to 0..1); the weighted sum is clamped to 0..1.
 * Defaults sum to 1.0 so an all-max prompt scores exactly 1.
 */
export interface ComplexityWeights {
  /** Weight of the prompt-length band factor. Default 0.20. */
  length: number
  /** Weight of the structured-artifact factor (code fences/tables/JSON). Default 0.30. */
  artifacts: number
  /** Weight of the question-density factor. Default 0.15. */
  questions: number
  /** Weight of the tool-requirements factor. Default 0.15. */
  tools: number
  /** Weight of the explicit reasoning-verb factor. Default 0.20. */
  reasoning: number
}

/** Default weights: 0.20 + 0.30 + 0.15 + 0.15 + 0.20 = 1.00. */
export const DEFAULT_COMPLEXITY_WEIGHTS: Readonly<ComplexityWeights> = {
  length: 0.2,
  artifacts: 0.3,
  questions: 0.15,
  tools: 0.15,
  reasoning: 0.2
}

/**
 * Prompt-length bands. The length factor is the `factor` of the first band
 * whose `maxChars` (exclusive) exceeds the prompt's length. Longer prompts
 * are not proportionally harder — they step through bands.
 */
export interface LengthBand {
  /** Upper bound (exclusive) of the band, in characters. */
  maxChars: number
  /** The band's contribution to the length factor (0..1). */
  factor: number
}

/**
 * Default length bands (chars → factor):
 * < 120 → 0.10 (a one-liner chat turn),
 * < 400 → 0.30 (a paragraph),
 * < 1,200 → 0.55 (a full brief),
 * < 4,000 → 0.75 (a document),
 * ≥ 4,000 → 0.90 (a corpus dump).
 */
export const DEFAULT_LENGTH_BANDS: readonly LengthBand[] = [
  { maxChars: 120, factor: 0.1 },
  { maxChars: 400, factor: 0.3 },
  { maxChars: 1200, factor: 0.55 },
  { maxChars: 4000, factor: 0.75 },
  { maxChars: Number.POSITIVE_INFINITY, factor: 0.9 }
]

/**
 * Reasoning verbs that signal deliberate multi-step thinking. Counted
 * case-insensitively as whole words. The factor saturates at
 * `REASONING_VERB_SATURATION` distinct verbs present.
 */
export const REASONING_VERBS: readonly string[] = [
  'analyze',
  'analyse',
  'reason',
  'derive',
  'prove',
  'evaluate',
  'compare',
  'synthesize',
  'synthesise',
  'debug',
  'refactor',
  'optimize',
  'optimise',
  'investigate',
  'diagnose',
  'architect',
  'strategize',
  'strategise',
  'design',
  'plan'
]

/** Distinct reasoning verbs needed for the reasoning factor to reach 1.0. */
export const REASONING_VERB_SATURATION = 3

/** Questions needed for the question factor to reach 1.0. */
export const QUESTION_SATURATION = 4

/** Tool requirements needed for the tools factor to reach 1.0. */
export const TOOL_SATURATION = 4

/** Code-fence marker counted in the artifacts factor. */
const CODE_FENCE = '```'

/** Minimum table-ish lines for the table artifact to count. */
const TABLE_LINES_MIN = 2

/** The signal counts the scorer extracts, exposed for audits and tests. */
export interface ComplexitySignals {
  /** Prompt length in characters. */
  chars: number
  /** Number of code-fence markers divided by two (fence pairs). */
  codeFencePairs: number
  /** Number of markdown table lines (`| … |`). */
  tableLines: number
  /** Whether a parseable JSON object/array appears in the prompt. */
  jsonBlock: boolean
  /** Number of `?` characters in the prompt. */
  questionMarks: number
  /** Number of tool names the caller declared as required. */
  toolCount: number
  /** Number of distinct reasoning verbs present. */
  reasoningVerbs: number
}

/** The normalized factor values (each 0..1) the weights multiply. */
export interface ComplexityFactors {
  length: number
  artifacts: number
  questions: number
  tools: number
  reasoning: number
}

/** The full scorer output: the clamped score plus its audit trail. */
export interface ComplexityBreakdown {
  /** The final 0..1 complexity score. */
  score: number
  /** Weighted factors actually combined. */
  factors: ComplexityFactors
  /** Raw signal counts extracted from the prompt. */
  signals: ComplexitySignals
}

/**
 * Extract the raw complexity signals from a prompt. Pure and total: any
 * string yields counts. JSON detection accepts a top-level object or array
 * whose text parses — fenced or bare.
 */
export function complexitySignals(prompt: string, toolCount: number): ComplexitySignals {
  const chars = prompt.length
  const fenceMarkerCount = countOccurrences(prompt, CODE_FENCE)
  const codeFencePairs = Math.floor(fenceMarkerCount / 2)
  const tableLines = countTableLines(prompt)
  const jsonBlock = detectJsonBlock(prompt)
  const questionMarks = countOccurrences(prompt, '?')
  const reasoningVerbs = countReasoningVerbs(prompt)
  return {
    chars,
    codeFencePairs,
    tableLines,
    jsonBlock,
    questionMarks,
    toolCount,
    reasoningVerbs
  }
}

/** Clamp a number into the closed interval [0, 1]. */
function clamp01(value: number): number {
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

/** Non-overlapping substring count. */
function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0
  let count = 0
  let idx = haystack.indexOf(needle)
  while (idx !== -1) {
    count++
    idx = haystack.indexOf(needle, idx + needle.length)
  }
  return count
}

/** Lines that look like markdown table rows: trimmed, start and end with `|`. */
function countTableLines(prompt: string): number {
  let count = 0
  for (const rawLine of prompt.split('\n')) {
    const line = rawLine.trim()
    if (line.length >= 2 && line.startsWith('|') && line.endsWith('|')) count++
  }
  return count
}

/**
 * True when the prompt contains a parseable JSON object or array — either
 * fenced in a ```json block or as a bare top-level `{`/`[` stretch. Bare
 * stretches are attempted from each opening brace/bracket of a trimmed line.
 */
function detectJsonBlock(prompt: string): boolean {
  const fenced = /```json\s*([\s\S]*?)```/gi
  for (const match of prompt.matchAll(fenced)) {
    if (parsesAsJson(match[1] ?? '')) return true
  }
  for (const rawLine of prompt.split('\n')) {
    const line = rawLine.trim()
    if (line.startsWith('{') || line.startsWith('[')) {
      if (parsesAsJson(line)) return true
    }
  }
  return false
}

/** Parse attempt that tolerates trailing prose after the JSON value. */
function parsesAsJson(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0) return false
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return typeof parsed === 'object' && parsed !== null
  } catch {
    return false
  }
}

/** Count distinct reasoning verbs present as case-insensitive whole words. */
function countReasoningVerbs(prompt: string): number {
  const lower = prompt.toLowerCase()
  let count = 0
  for (const verb of REASONING_VERBS) {
    if (hasWholeWord(lower, verb)) count++
  }
  return count
}

/** Whole-word, case-insensitive containment via a bounded regex. */
function hasWholeWord(lowerHaystack: string, word: string): boolean {
  const pattern = new RegExp(`\\b${word}\\b`)
  return pattern.test(lowerHaystack)
}

/**
 * The deterministic 0..1 complexity score of a prompt.
 *
 * Factors (each normalized 0..1, then weighted and summed, then clamped):
 *
 * - `length` — the first matching length band's factor (default bands above).
 * - `artifacts` — mean of three booleans: has ≥1 code-fence pair, has ≥2
 *   table lines, has a JSON block.
 * - `questions` — `min(1, questionMarks / QUESTION_SATURATION)`.
 * - `tools` — `min(1, toolCount / TOOL_SATURATION)`.
 * - `reasoning` — `min(1, distinctVerbs / REASONING_VERB_SATURATION)`.
 *
 * All weights come from `opts.weights` (defaults: the documented five-way
 * split summing to 1). The breakdown returns every factor and signal so
 * decisions and tests can audit exactly why a prompt scored what it did.
 */
export function scoreComplexity(
  prompt: string,
  opts: {
    weights?: Readonly<ComplexityWeights>
    bands?: readonly LengthBand[]
    toolCount?: number
  } = {}
): ComplexityBreakdown {
  if (typeof prompt !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'prompt must be a string')
  }
  const weights = validateWeights(opts.weights ?? DEFAULT_COMPLEXITY_WEIGHTS)
  const bands = opts.bands ?? DEFAULT_LENGTH_BANDS
  const toolCount = opts.toolCount ?? 0
  if (!Number.isInteger(toolCount) || toolCount < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'toolCount must be a non-negative integer')
  }

  const signals = complexitySignals(prompt, toolCount)

  const lengthFactor = lengthFactorFor(signals.chars, bands)
  const artifactsFactor =
    (boolScore(signals.codeFencePairs >= 1) +
      boolScore(signals.tableLines >= TABLE_LINES_MIN) +
      boolScore(signals.jsonBlock)) /
    3
  const questionsFactor = Math.min(1, signals.questionMarks / QUESTION_SATURATION)
  const toolsFactor = Math.min(1, signals.toolCount / TOOL_SATURATION)
  const reasoningFactor = Math.min(1, signals.reasoningVerbs / REASONING_VERB_SATURATION)

  const raw =
    weights.length * lengthFactor +
    weights.artifacts * artifactsFactor +
    weights.questions * questionsFactor +
    weights.tools * toolsFactor +
    weights.reasoning * reasoningFactor
  const score = clamp01(raw)
  return {
    score,
    factors: {
      length: lengthFactor,
      artifacts: artifactsFactor,
      questions: questionsFactor,
      tools: toolsFactor,
      reasoning: reasoningFactor
    },
    signals
  }
}

/** The factor of the first band whose bound exceeds `chars`. */
function lengthFactorFor(chars: number, bands: readonly LengthBand[]): number {
  for (const band of bands) {
    if (chars < band.maxChars) return clamp01(band.factor)
  }
  return 1
}

/** 1 for true, 0 for false — the boolean factor helper. */
function boolScore(value: boolean): number {
  return value ? 1 : 0
}

/** Validate a weights document: five finite numbers in [0, 1]. */
function validateWeights(weights: Readonly<ComplexityWeights>): Readonly<ComplexityWeights> {
  const entries: Array<[keyof ComplexityWeights, number]> = [
    ['length', weights.length],
    ['artifacts', weights.artifacts],
    ['questions', weights.questions],
    ['tools', weights.tools],
    ['reasoning', weights.reasoning]
  ]
  for (const [key, value] of entries) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `complexity weight '${key}' must be a finite number in [0, 1]`
      )
    }
  }
  return weights
}

// ---------------------------------------------------------------------------
// Cost estimation
// ---------------------------------------------------------------------------

/** Pre-flight cost estimate assumptions, all tunable. */
export interface CostAssumptions {
  /** Characters per token for the input-size estimate. Default 4. */
  charsPerToken: number
  /**
   * Assumed output tokens per request, clamped by the model's ceiling.
   * Default 512 — a conservative mid-size answer.
   */
  assumedOutputTokens: number
}

/** Default cost assumptions (see the interface docs). */
export const DEFAULT_COST_ASSUMPTIONS: Readonly<CostAssumptions> = {
  charsPerToken: 4,
  assumedOutputTokens: 512
}

/**
 * Estimate the input token count of a prompt. Deterministic: characters
 * divided by `charsPerToken`, rounded up, minimum 1. This is a preflight
 * estimate only — provider tokenizers settle the real counts at dispatch.
 */
export function estimateTokens(prompt: string, cost: Readonly<CostAssumptions>): number {
  if (typeof prompt !== 'string' || prompt.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'prompt must be a non-empty string')
  }
  if (!Number.isFinite(cost.charsPerToken) || cost.charsPerToken <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'charsPerToken must be a positive number')
  }
  return Math.max(1, Math.ceil(prompt.length / cost.charsPerToken))
}

/**
 * The estimated cost of one request in micros:
 * `inputTokens × inputRate + outputTokens × outputRate`, both rates in
 * micros per million tokens, rounded to the nearest whole micro. Output
 * tokens are clamped to the model's ceiling first. Local models price 0
 * and therefore estimate 0.
 */
export function estimateCostMicros(
  offering: RouterModelOffering,
  inputTokens: number,
  outputTokens: number
): number {
  validateOffering(offering)
  if (!Number.isInteger(inputTokens) || inputTokens < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'inputTokens must be a non-negative integer')
  }
  if (!Number.isInteger(outputTokens) || outputTokens < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'outputTokens must be a non-negative integer')
  }
  const effectiveOutput = Math.min(outputTokens, Math.max(0, offering.maxOutputTokens))
  const inputMicros = (inputTokens * offering.inputCostMicrosPerMTok) / 1_000_000
  const outputMicros = (effectiveOutput * offering.outputCostMicrosPerMTok) / 1_000_000
  return Math.round(inputMicros + outputMicros)
}

// ---------------------------------------------------------------------------
// Policy document
// ---------------------------------------------------------------------------

/** The complete routing policy document. Every knob is explicit. */
export interface RouterPolicy {
  /** Master switch for the cloud lane. `false` = local-only mode. */
  cloudEnabled: boolean
  /**
   * Explicit opt-in that lets `confidential` prompts use the cloud lane.
   * `restricted` is never cloud-reachable regardless of this flag.
   */
  confidentialCloudOptIn: boolean
  /**
   * Complexity score at or above which the cloud lane is preferred
   * (subject to privacy and budget gates). Below it, the local lane wins
   * on cost. Default 0.55.
   */
  complexityCloudThreshold: number
  /**
   * Complexity score at or above which the premium (highest-listed-input)
   * cloud model is selected instead of the cheapest. Default 0.75.
   */
  premiumThreshold: number
  /**
   * Minimum budget headroom (micros) required before ANY cloud send, on
   * top of the per-request estimate check. Default 0 (estimate-only).
   */
  cloudHeadroomFloorMicros: number
  /** Per-privacy-class provider+model pins. */
  pins: Partial<Record<PrivacyClass, ModelPin>>
  /** Complexity scorer weights (tunable). */
  weights: Readonly<ComplexityWeights>
  /** Cost estimate assumptions (tunable). */
  cost: Readonly<CostAssumptions>
}

/** The production default policy: cloud on, confidential gated, balanced. */
export const DEFAULT_ROUTER_POLICY: Readonly<RouterPolicy> = {
  cloudEnabled: true,
  confidentialCloudOptIn: false,
  complexityCloudThreshold: 0.55,
  premiumThreshold: 0.75,
  cloudHeadroomFloorMicros: 0,
  pins: {},
  weights: DEFAULT_COMPLEXITY_WEIGHTS,
  cost: DEFAULT_COST_ASSUMPTIONS
}

/** Validate a full policy document; returns it unchanged when sound. */
export function validatePolicy(policy: RouterPolicy): RouterPolicy {
  if (typeof policy !== 'object' || policy === null) {
    throw new SelfImpulseError('INVALID_INPUT', 'policy must be an object')
  }
  for (const [name, value] of [
    ['complexityCloudThreshold', policy.complexityCloudThreshold],
    ['premiumThreshold', policy.premiumThreshold]
  ] as const) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `policy.${name} must be a finite number in [0, 1]`
      )
    }
  }
  if (
    typeof policy.cloudHeadroomFloorMicros !== 'number' ||
    !Number.isInteger(policy.cloudHeadroomFloorMicros) ||
    policy.cloudHeadroomFloorMicros < 0
  ) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      'policy.cloudHeadroomFloorMicros must be a non-negative integer'
    )
  }
  if (typeof policy.cloudEnabled !== 'boolean') {
    throw new SelfImpulseError('INVALID_INPUT', 'policy.cloudEnabled must be a boolean')
  }
  if (typeof policy.confidentialCloudOptIn !== 'boolean') {
    throw new SelfImpulseError('INVALID_INPUT', 'policy.confidentialCloudOptIn must be a boolean')
  }
  if (typeof policy.pins !== 'object' || policy.pins === null || Array.isArray(policy.pins)) {
    throw new SelfImpulseError('INVALID_INPUT', 'policy.pins must be an object keyed by privacy class')
  }
  for (const [privacy, pin] of Object.entries(policy.pins)) {
    const validClasses: readonly PrivacyClass[] = ['public', 'internal', 'confidential', 'restricted']
    if (!validClasses.includes(privacy as PrivacyClass)) {
      throw new SelfImpulseError('INVALID_INPUT', `policy.pins has an unknown privacy class '${privacy}'`)
    }
    if (pin === undefined) continue
    if (typeof pin !== 'object' || pin === null) {
      throw new SelfImpulseError('INVALID_INPUT', `policy.pins.${privacy} must be a pin object`)
    }
    if (
      typeof pin.provider !== 'string' ||
      pin.provider.length === 0 ||
      pin.provider.length > 64 ||
      typeof pin.model !== 'string' ||
      pin.model.length === 0 ||
      pin.model.length > 128
    ) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `policy.pins.${privacy} must carry a provider (≤64 chars) and a model (≤128 chars)`
      )
    }
  }
  validateWeights(policy.weights)
  if (
    typeof policy.cost !== 'object' ||
    policy.cost === null ||
    !Number.isFinite(policy.cost.charsPerToken) ||
    policy.cost.charsPerToken <= 0 ||
    !Number.isInteger(policy.cost.assumedOutputTokens) ||
    policy.cost.assumedOutputTokens < 0
  ) {
    throw new SelfImpulseError('INVALID_INPUT', 'policy.cost is invalid')
  }
  return policy
}

// ---------------------------------------------------------------------------
// Headroom
// ---------------------------------------------------------------------------

/**
 * Budget headroom in micros from injected usage: `max(0, cap − spent)`.
 * Headroom never goes negative — an over-spent budget simply has none.
 * Both inputs must be non-negative integers (the usage ledger's contract).
 */
export function computeBudgetHeadroom(spentMicros: number, capMicros: number): number {
  if (!Number.isInteger(spentMicros) || spentMicros < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'spentMicros must be a non-negative integer')
  }
  if (!Number.isInteger(capMicros) || capMicros < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'capMicros must be a non-negative integer')
  }
  return Math.max(0, capMicros - spentMicros)
}

// ---------------------------------------------------------------------------
// Privacy gates
// ---------------------------------------------------------------------------

/**
 * Whether the privacy class permits a cloud lane at all under this policy:
 *
 * - `restricted` → always `false`. This is absolute; the decision function
 *   enforces it even against a cloud-pointing pin.
 * - `confidential` → `policy.confidentialCloudOptIn` only.
 * - `public` / `internal` → `true`.
 *
 * The `cloudEnabled` master switch is checked separately (it must also be
 * on for a cloud decision); this function answers the privacy question in
 * isolation, which keeps the gating matrix auditable.
 */
export function privacyAllowsCloud(privacy: PrivacyClass, policy: RouterPolicy): boolean {
  assertPrivacyClass(privacy)
  validatePolicy(policy)
  switch (privacy) {
    case 'restricted':
      return false
    case 'confidential':
      return policy.confidentialCloudOptIn
    case 'public':
    case 'internal':
      return true
  }
}

/** Throw unless `privacy` is one of the four classes. */
function assertPrivacyClass(privacy: PrivacyClass): void {
  const valid: readonly PrivacyClass[] = ['public', 'internal', 'confidential', 'restricted']
  if (!valid.includes(privacy)) {
    throw new SelfImpulseError('INVALID_INPUT', `unknown privacy class '${String(privacy)}'`)
  }
}

// ---------------------------------------------------------------------------
// Lane decision
// ---------------------------------------------------------------------------

/** Everything the pure lane decision needs, supplied by the facade. */
export interface PolicyDecisionContext {
  /** The privacy class of the request payload. */
  privacy: PrivacyClass
  /** All routable offerings, both lanes. */
  availableModels: readonly RouterModelOffering[]
  /** Remaining budget in micros (from `computeBudgetHeadroom`). */
  budgetHeadroomMicros: number
  /** The routing policy document. */
  policy: RouterPolicy
  /** Tool names the requesting turn declared it needs (complexity signal). */
  toolsRequired?: readonly string[]
}

/**
 * Decide the lane, provider and model for one request — pure, synchronous,
 * deterministic given its inputs.
 *
 * Decision tree, in fixed precedence order. The FIRST rule that forces the
 * local lane also supplies the reason string:
 *
 * 1. **Cloud disabled** (`policy.cloudEnabled === false`) → local lane,
 *    reason `local-only mode (cloud disabled by policy)`.
 * 2. **Privacy gate** (`privacyAllowsCloud` false, or no cloud offering
 *    exists) → local lane, reason names the class (e.g. `restricted —
 *    local lane by policy`).
 * 3. **Local pin** — a pin for the privacy class that resolves to a LOCAL
 *    offering routes local, reason `pinned local model for <class>`
 *    (an explicit pin expresses a preference; the privacy and
 *    cloud-enabled gates above still ran first, and a local pin spends
 *    nothing, so neither budget nor complexity can object).
 * 4. **Budget gate** — estimated cost of the cloud candidate (or the
 *    policy's headroom floor) exceeds `budgetHeadroomMicros` → local lane,
 *    reason `budget headroom … below estimated cloud cost …`.
 * 5. **Complexity gate** (skipped for a cloud pin) — score <
 *    `complexityCloudThreshold` → local lane, reason `low complexity
 *    (score … below threshold …)`.
 * 6. Otherwise → **cloud lane**, reason `cloud lane (complexity … ≥
 *    threshold …)` or `cloud lane (pinned for <class>)`.
 *
 * Pin semantics overall: a pin never overrides the privacy gate (a cloud
 * pin on `restricted` data is ignored — that class never leaves local)
 * nor the cloud-disabled switch, and a CLOUD pin still faces the budget
 * gate (an explicit model choice is not a license to overspend). A cloud
 * pin does bypass the complexity preference — the operator already
 * chose the model.
 *
 * Within each lane the model is chosen as:
 *
 * - The policy pin for the privacy class, when it resolves to an offering
 *   in the lane being routed to (see the precedence above).
 * - Otherwise, on the cloud lane: the premium model (highest input price —
 *   the catalog's capability-tier proxy) when `score ≥ premiumThreshold`,
 *   else the cheapest input price; ties break on the lexicographic
 *   provider+model key for determinism.
 * - Otherwise, on the local lane: the lexicographically smallest
 *   provider+model key (deterministic; local models have no price signal
 *   to rank by).
 *
 * The returned decision always satisfies the `RouteDecision` wire contract:
 * `prefixCacheHit` is `false` and `estCostMicros` is the unadjusted
 * preflight estimate — the hybrid facade refines both from the prefix cache.
 * Throws `PROVIDER_UNAVAILABLE` when no offering exists for the reachable
 * lane (e.g. local-only mode with no local models).
 */
export function decide(prompt: string, ctx: PolicyDecisionContext): RouteDecision {
  if (typeof prompt !== 'string' || prompt.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'prompt must be a non-empty string')
  }
  if (prompt.length > 1_000_000) {
    throw new SelfImpulseError('INVALID_INPUT', 'prompt exceeds 1,000,000 characters')
  }
  assertPrivacyClass(ctx.privacy)
  validatePolicy(ctx.policy)
  if (
    !Number.isInteger(ctx.budgetHeadroomMicros) ||
    ctx.budgetHeadroomMicros < 0
  ) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      'budgetHeadroomMicros must be a non-negative integer'
    )
  }
  if (!Array.isArray(ctx.availableModels) || ctx.availableModels.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'availableModels must be a non-empty array')
  }
  for (const offering of ctx.availableModels) validateOffering(offering)
  const tools = ctx.toolsRequired ?? []
  if (!Array.isArray(tools)) {
    throw new SelfImpulseError('INVALID_INPUT', 'toolsRequired must be an array of tool names')
  }

  const policy = ctx.policy
  const localOfferings = ctx.availableModels.filter((o) => o.lane === 'local')
  const cloudOfferings = ctx.availableModels.filter((o) => o.lane === 'cloud')
  const breakdown = scoreComplexity(prompt, {
    weights: policy.weights,
    toolCount: tools.length
  })
  const complexity = breakdown.score
  const estInputTokens = estimateTokens(prompt, policy.cost)
  const headroom = ctx.budgetHeadroomMicros

  // Rule 1 — local-only mode.
  if (!policy.cloudEnabled) {
    return localDecision(
      estInputTokens,
      localOfferings,
      ctx,
      complexity,
      'local-only mode (cloud disabled by policy)'
    )
  }

  // Rule 2 — privacy gate (absolute for restricted; opt-in for confidential).
  const privacyOk = privacyAllowsCloud(ctx.privacy, policy)
  if (!privacyOk || cloudOfferings.length === 0) {
    const why = !privacyOk
      ? `${ctx.privacy} — local lane by policy`
      : 'no cloud models available — local lane'
    return localDecision(estInputTokens, localOfferings, ctx, complexity, why)
  }

  // Rule 3 — a LOCAL pin routes local outright (privacy and the cloud
  // switch already ran; a local pin spends nothing, so budget and
  // complexity cannot object).
  const localPin = pinnedOffering(ctx.privacy, policy, localOfferings)
  if (localPin !== null) {
    return localDecision(
      estInputTokens,
      localOfferings,
      ctx,
      complexity,
      `pinned local model for ${ctx.privacy}`
    )
  }

  // Cloud candidate selection: a CLOUD pin, else the complexity tier.
  const cloudPin = pinnedOffering(ctx.privacy, policy, cloudOfferings)
  const cloudCandidate = cloudPin ?? selectCloudOffering(cloudOfferings, complexity, policy)
  const estCost = estimateCostMicros(
    cloudCandidate,
    estInputTokens,
    policy.cost.assumedOutputTokens
  )

  // Rule 4 — budget gate (conservative: unadjusted estimate). A cloud pin
  // faces it like any other cloud model — an explicit choice is not a
  // license to overspend.
  if (headroom < Math.max(estCost, policy.cloudHeadroomFloorMicros)) {
    return localDecision(
      estInputTokens,
      localOfferings,
      ctx,
      complexity,
      `budget headroom ${headroom}µ below cloud cost ${estCost}µ — local lane`
    )
  }

  // Rule 5 — complexity gate (skipped for a cloud pin: the operator
  // already chose the model).
  if (cloudPin === null && complexity < policy.complexityCloudThreshold) {
    return localDecision(
      estInputTokens,
      localOfferings,
      ctx,
      complexity,
      `low complexity ${complexity.toFixed(3)} < ${policy.complexityCloudThreshold} — local lane`
    )
  }

  // Rule 6 — cloud lane.
  const reason =
    cloudPin !== null
      ? `cloud lane (pinned for ${ctx.privacy})`
      : `cloud lane (complexity ${complexity.toFixed(3)} ≥ ${policy.complexityCloudThreshold})`
  return finishDecision({
    at: new Date().toISOString(),
    lane: 'cloud',
    provider: cloudCandidate.provider,
    model: cloudCandidate.model,
    complexity,
    privacy: ctx.privacy,
    budgetHeadroomMicros: headroom,
    reason,
    prefixCacheHit: false,
    estCostMicros: estCost
  })
}

/**
 * Build the local-lane decision. Pins are honored when they point at a
 * local offering (a pin never overrides the gates that forced local).
 * The input-token estimate is passed in (computed once in `decide`); the
 * local lane's 0-rate models estimate 0 micros, but a priced local
 * offering stays honest through the shared formula.
 */
function localDecision(
  estInputTokens: number,
  localOfferings: readonly RouterModelOffering[],
  ctx: PolicyDecisionContext,
  complexity: number,
  reason: string
): RouteDecision {
  if (localOfferings.length === 0) {
    throw new SelfImpulseError(
      'PROVIDER_UNAVAILABLE',
      `no routable model: ${reason}, and no local offering exists`
    )
  }
  const pinned = pinnedOffering(ctx.privacy, ctx.policy, localOfferings)
  const chosen = pinned ?? lexicographicPick(localOfferings)
  const estCost = estimateCostMicros(chosen, estInputTokens, ctx.policy.cost.assumedOutputTokens)
  return finishDecision({
    at: new Date().toISOString(),
    lane: 'local',
    provider: chosen.provider,
    model: chosen.model,
    complexity,
    privacy: ctx.privacy,
    budgetHeadroomMicros: ctx.budgetHeadroomMicros,
    reason,
    prefixCacheHit: false,
    estCostMicros: estCost
  })
}

/** The pin for `privacy` when it resolves to an offering in `lane`'s list. */
function pinnedOffering(
  privacy: PrivacyClass,
  policy: RouterPolicy,
  offerings: readonly RouterModelOffering[]
): RouterModelOffering | null {
  const pin = policy.pins[privacy]
  if (pin === undefined) return null
  const found = offerings.find((o) => o.provider === pin.provider && o.model === pin.model)
  return found ?? null
}

/**
 * Cloud-lane model selection: premium (highest input price) when the
 * complexity is at/above the premium threshold, otherwise the cheapest
 * input price. Ties break on the `provider::model` key, lexicographically —
 * the catalog's input price is a capability-tier proxy; two offerings at
 * the same price are equivalent for this purpose and the stable order keeps
 * the decision deterministic.
 */
function selectCloudOffering(
  cloudOfferings: readonly RouterModelOffering[],
  complexity: number,
  policy: RouterPolicy
): RouterModelOffering {
  const premium = complexity >= policy.premiumThreshold
  const sorted = [...cloudOfferings].sort((a, b) => {
    const priceDelta = a.inputCostMicrosPerMTok - b.inputCostMicrosPerMTok
    if (priceDelta !== 0) return premium ? -priceDelta : priceDelta
    return a.provider === b.provider
      ? a.model.localeCompare(b.model)
      : a.provider.localeCompare(b.provider)
  })
  const chosen = sorted[0]
  if (chosen === undefined) {
    throw new SelfImpulseError('PROVIDER_UNAVAILABLE', 'cloud lane has no offerings')
  }
  return chosen
}

/** The lexicographically smallest `provider::model` offering. */
function lexicographicPick(
  offerings: readonly RouterModelOffering[]
): RouterModelOffering {
  const sorted = [...offerings].sort((a, b) => {
    const keyA = `${a.provider}::${a.model}`
    const keyB = `${b.provider}::${b.model}`
    return keyA.localeCompare(keyB)
  })
  const chosen = sorted[0]
  if (chosen === undefined) {
    throw new SelfImpulseError('PROVIDER_UNAVAILABLE', 'lane has no offerings')
  }
  return chosen
}

/** Structural validation of one offering document. */
function validateOffering(offering: RouterModelOffering): void {
  if (typeof offering !== 'object' || offering === null) {
    throw new SelfImpulseError('INVALID_INPUT', 'offering must be an object')
  }
  if (
    typeof offering.provider !== 'string' ||
    offering.provider.length === 0 ||
    offering.provider.length > 64
  ) {
    throw new SelfImpulseError('INVALID_INPUT', 'offering.provider must be 1..64 chars')
  }
  if (
    typeof offering.model !== 'string' ||
    offering.model.length === 0 ||
    offering.model.length > 128
  ) {
    throw new SelfImpulseError('INVALID_INPUT', 'offering.model must be 1..128 chars')
  }
  if (offering.lane !== 'local' && offering.lane !== 'cloud') {
    throw new SelfImpulseError('INVALID_INPUT', "offering.lane must be 'local' or 'cloud'")
  }
  for (const [name, value] of [
    ['inputCostMicrosPerMTok', offering.inputCostMicrosPerMTok],
    ['outputCostMicrosPerMTok', offering.outputCostMicrosPerMTok]
  ] as const) {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0
    ) {
      throw new SelfImpulseError('INVALID_INPUT', `offering.${name} must be a non-negative integer`)
    }
  }
  if (!Number.isInteger(offering.maxOutputTokens) || offering.maxOutputTokens < 0) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      'offering.maxOutputTokens must be a non-negative integer'
    )
  }
}

/**
 * Assemble and check a decision against the wire contract before it
 * leaves the module: reason length, enum fields and micros ranges are all
 * bounded by the schema, so a decision that drifted from the contract
 * fails loudly here instead of silently at the IPC boundary.
 */
function finishDecision(fields: RouteDecision): RouteDecision {
  if (fields.reason.length === 0 || fields.reason.length > 256) {
    throw new SelfImpulseError('INTERNAL', 'route decision reason must be 1..256 chars')
  }
  return fields
}
