/**
 * Sensitivity Router — local-first routing decided by data sensitivity.
 *
 * A pure, deterministic classifier examines outgoing request text and
 * assigns a sensitivity tier before anything leaves the device:
 *
 *   S0 public     — no sensitive material recognised.
 *   S1 internal   — internal hostnames/paths and "internal use" markers.
 *   S2 sensitive  — personal data (email, phone, postal address), health
 *                   keywords without an identifier, and "confidential" /
 *                   "trade secret" markers.
 *   S3 regulated  — credentials, payment/bank/government identifiers, and
 *                   health keywords combined with an identifier (MRN,
 *                   record #, DOB).
 *
 * The assessment records counts and coarse categories only — never matched
 * raw text — and every routing explanation is built from the tier,
 * categories, and model references, so a decision can be shown to a person
 * (and stored in the egress ledger) without exposing the content itself.
 *
 * Routing matrix (localAvailable / cloudAvailable default: cloud counts as
 * available unless explicitly `false`):
 *
 *   tier | condition                                        | route
 *   -----+--------------------------------------------------+--------------
 *   S3   | local available                                  | local
 *   S3   | no local model                                   | block (fail closed)
 *   S2   | redactSensitiveForCloud && cloud available       | redacted-cloud
 *   S2   | otherwise, local available                       | local
 *   S2   | otherwise, no local model                        | block (fail closed)
 *   S1   | hard complexity && cloud allowed && available    | cloud
 *   S1   | local available                                  | local
 *   S1   | cloud allowed && available                       | cloud
 *   S1   | otherwise                                        | block
 *   S0   | simple && local available                        | local (cheap-first)
 *   S0   | simple && no local && cloud available            | cloud
 *   S0   | hard/unspecified && cloud available              | cloud
 *   S0   | hard/unspecified && no cloud && local available  | local
 *   S0   | neither available                                | block
 *
 * "cloud allowed" means tier rank <= allowCloudAtTier (default S1). A tier
 * above allowCloudAtTier never yields plain cloud. The single exception is
 * the S2 redacted-cloud path: redaction happens at the caller, the decision
 * itself carries no text, and redacted-cloud is only ever produced at S2 or
 * below — S3 never leaves the device in any form. When no local model is
 * available for S2/S3 content the request is BLOCKED, never silently sent
 * to the cloud: failing closed is the designed behaviour.
 *
 * Detector rules (deterministic, documented here because several are
 * judgement calls):
 * - Credential recognisers mirror the credential patterns used elsewhere in
 *   this codebase: token prefixes, key-value credential fields, bearer
 *   tokens, and private-key headers.
 * - Payment cards: a 13–19 digit candidate (digits optionally separated by
 *   single spaces/hyphens) counts only when it passes the Luhn check. This
 *   applies across the whole range — candidates of 15+ digits must pass
 *   Luhn, and 13–14 digit numbers without a Luhn pass do not count either.
 *   Card candidates overlapping a recognised bank-identifier match are not
 *   double-counted, and phone recognisers skip matches overlapping a
 *   counted card.
 * - Phone: candidates are 10–15 digits in 2–5 digit groups joined by
 *   spaces/dots/dashes (optional `+` country code and `(area)` prefix).
 *   Date/timestamp runs, counted cards, IPv4 addresses, thousands grouping
 *   ("12 345 678 901") and fragments of machine identifiers (run/session/
 *   sub-agent ids such as "sub_05b87380-5797-4455-…") are not phone numbers.
 * - Health: keywords alone are S2. A health keyword combined with an
 *   identifier-ish marker (MRN, record #, DOB) anywhere in the same text is
 *   S3. An identifier marker alone, with no health keyword, is not a health
 *   finding (markers like "DOB" are too noisy on their own).
 * - "confidential" and "trade secret" markers are S2 (category internal);
 *   "internal use only" / "internal-use" markers are S1 (category internal).
 * - Findings are aggregated per coarse category (credential, financial,
 *   health, pii, internal); reasons are reported per recogniser with
 *   counts, e.g. "Found 2 email address(es) — personal data". Counts are
 *   recogniser hits; overlapping recognisers can each count the same span.
 *
 * This module is pure: no filesystem, no clock except through the injected
 * `now` in SensitivityRouter, no network. The caller performs any redaction
 * for the redacted-cloud route and owns sending; this module only decides.
 */

/* ── Types ─────────────────────────────────────────────────────────────────── */

export type SensitivityTier = 'S0' | 'S1' | 'S2' | 'S3'

export type RouteTarget = 'local' | 'cloud' | 'redacted-cloud' | 'block'

export interface SensitivityFinding {
  category: string
  count: number
}

export interface SensitivityAssessment {
  tier: SensitivityTier
  categories: string[]
  findings: SensitivityFinding[]
  reasons: string[]
}

export interface RoutingPolicy {
  localModelRef?: string
  cloudModelRef?: string
  allowCloudAtTier?: SensitivityTier
  redactSensitiveForCloud?: boolean
}

export interface RoutingDecision {
  route: RouteTarget
  tier: SensitivityTier
  categories: string[]
  destination: string
  explanation: string
  assessment: SensitivityAssessment
}

export interface EgressLedgerEntry {
  at: string
  tier: SensitivityTier
  route: RouteTarget
  destination: string
  categories: string[]
  bytes: number
}

/** A Sensitivity Router configuration error (invalid policy / input shape). */
export class SensitivityRouterError extends Error {
  override readonly name: string = 'SensitivityRouterError'
}

/* ── Internals ─────────────────────────────────────────────────────────────── */

const TIERS: readonly SensitivityTier[] = ['S0', 'S1', 'S2', 'S3']

const TIER_RANK: Record<SensitivityTier, number> = { S0: 0, S1: 1, S2: 2, S3: 3 }

const DEFAULT_LOCAL_MODEL_REF = 'local-model'
const DEFAULT_CLOUD_MODEL_REF = 'cloud-model'
const DEFAULT_ALLOW_CLOUD_AT_TIER: SensitivityTier = 'S1'

interface ResolvedPolicy {
  localModelRef: string
  cloudModelRef: string
  allowCloudAtTier: SensitivityTier
  redactSensitiveForCloud: boolean
}

function resolvePolicy(policy?: RoutingPolicy): ResolvedPolicy {
  if (policy === undefined) {
    return {
      localModelRef: DEFAULT_LOCAL_MODEL_REF,
      cloudModelRef: DEFAULT_CLOUD_MODEL_REF,
      allowCloudAtTier: DEFAULT_ALLOW_CLOUD_AT_TIER,
      redactSensitiveForCloud: false
    }
  }
  if (policy === null || typeof policy !== 'object') {
    throw new SensitivityRouterError('Invalid routing policy: policy must be an object')
  }

  const localModelRef = policy.localModelRef ?? DEFAULT_LOCAL_MODEL_REF
  if (typeof localModelRef !== 'string' || localModelRef.trim() === '') {
    throw new SensitivityRouterError(
      'Invalid routing policy: localModelRef must be a non-empty string'
    )
  }

  const cloudModelRef = policy.cloudModelRef ?? DEFAULT_CLOUD_MODEL_REF
  if (typeof cloudModelRef !== 'string' || cloudModelRef.trim() === '') {
    throw new SensitivityRouterError(
      'Invalid routing policy: cloudModelRef must be a non-empty string'
    )
  }

  const allowCloudAtTier = policy.allowCloudAtTier ?? DEFAULT_ALLOW_CLOUD_AT_TIER
  if (!(TIERS as readonly string[]).includes(allowCloudAtTier)) {
    throw new SensitivityRouterError(
      `Invalid routing policy: unknown allowCloudAtTier tier "${String(allowCloudAtTier)}"`
    )
  }
  if (allowCloudAtTier === 'S3') {
    throw new SensitivityRouterError(
      "Invalid routing policy: allowCloudAtTier 'S3' contradicts the local-only rule " +
        'for regulated content — S3 never leaves the device and fails closed instead'
    )
  }

  const redactSensitiveForCloud = policy.redactSensitiveForCloud ?? false
  if (typeof redactSensitiveForCloud !== 'boolean') {
    throw new SensitivityRouterError(
      'Invalid routing policy: redactSensitiveForCloud must be a boolean'
    )
  }

  return { localModelRef, cloudModelRef, allowCloudAtTier, redactSensitiveForCloud }
}

/** Standard Luhn check over a string of decimal digits. */
function luhnValid(digits: string): boolean {
  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48
    if (d < 0 || d > 9) return false
    if (double) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    double = !double
  }
  return digits.length > 0 && sum % 10 === 0
}

function countMatches(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length
}

function digitsOf(value: string): string {
  return value.replace(/[^0-9]/g, '')
}

/**
 * A digit run that reads as a calendar date or timestamp is not a phone
 * number. Screenshot filenames ("Screenshot 2026-12-17 113623.png") and log
 * lines otherwise count as 10+ digit numbers and escalate ordinary text to
 * S2 pii.
 */
function looksLikeDateTime(value: string): boolean {
  return (
    /\b(?:19|20)\d{2}[\s./-]\d{1,2}[\s./-]\d{1,2}\b/.test(value) ||
    /\b\d{1,2}[\s./-]\d{1,2}[\s./-](?:19|20)\d{2}\b/.test(value)
  )
}

interface Span {
  start: number
  end: number
}

function overlapsAny(span: Span, spans: readonly Span[]): boolean {
  return spans.some((s) => span.start < s.end && s.start < span.end)
}

/**
 * Phone candidate shape: an optional `+` country code, an optional
 * parenthesised area code, then 2–5 digit groups joined by spaces, dots or
 * dashes. The digit total (10–15) is checked after the match, so the group
 * bounds only decide where a candidate can start and end; 2–5 covers the
 * common formats `+1 555-123-4567`, `+91 98765 43210`, `(555) 123-4567`,
 * `555 123 4567` and `98765 43210`.
 */
const PHONE_CANDIDATE =
  /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{2,5}(?:[\s.-]\d{2,5}){1,}/g

/**
 * True when a phone candidate is a fragment of a larger machine identifier
 * rather than free-standing text. Run, session and sub-agent ids are
 * hyphenated digit/letter tokens (`sub_05b87380-5797-4455-ae81-...`) and the
 * phone shape happily matches the middle `7380-5797-4455`. A candidate glued
 * to a word character, or to one through a single `-`, `_` or `.` separator,
 * is an identifier fragment, not a phone number.
 */
function embeddedInIdentifier(text: string, start: number, end: number): boolean {
  const word = (ch: string | undefined): boolean =>
    ch !== undefined && /[A-Za-z0-9_]/.test(ch)
  const glue = (ch: string | undefined): boolean => ch !== undefined && /[-._]/.test(ch)
  return (
    word(text[start - 1]) ||
    word(text[end]) ||
    (glue(text[start - 1]) && word(text[start - 2])) ||
    (glue(text[end]) && word(text[end + 1]))
  )
}

/**
 * A dotted quad of 1–3 digit octets is an IPv4 address (URLs, logs, network
 * configs), not a phone number. Without this, `169.254.169.254` reads as a
 * 12-digit phone number and escalates ordinary text to S2 pii.
 */
function looksLikeIpv4(value: string): boolean {
  const parts = value.trim().split('.')
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  )
}

/**
 * Space-separated groups where every group after the first is exactly three
 * digits are digit grouping (`12 345 678 901`), not a phone number. The guard
 * only applies to pure space separators without `+` or parentheses, so
 * `555 123 4567` (3-3-4) and `98765 43210` (5-5) stay phones.
 */
function looksLikeThousandsGrouping(value: string): boolean {
  const trimmed = value.trim()
  if (/[+()]/.test(trimmed)) return false
  const groups = trimmed.split(/\s+/)
  if (groups.length < 3 || !groups.every((group) => /^\d+$/.test(group))) return false
  return groups.slice(1).every((group) => group.length === 3)
}

/**
 * Count phone numbers: 10–15 digits, excluding date/timestamp runs, counted
 * payment cards, IPv4 addresses, thousands grouping, and fragments of machine
 * identifiers. See the detector rules in the module header.
 */
function countPhoneNumbers(text: string, cardSpans: readonly Span[]): number {
  let count = 0
  for (const match of text.matchAll(PHONE_CANDIDATE)) {
    const value = match[0]
    const digits = digitsOf(value)
    if (digits.length < 10 || digits.length > 15) continue
    if (looksLikeDateTime(value)) continue
    if (looksLikeIpv4(value)) continue
    if (looksLikeThousandsGrouping(value)) continue
    const span = { start: match.index, end: match.index + value.length }
    if (overlapsAny(span, cardSpans)) continue
    if (embeddedInIdentifier(text, span.start, span.end)) continue
    count += 1
  }
  return count
}

/* ── Assessment ────────────────────────────────────────────────────────────── */

export function assessSensitivity(text: string): SensitivityAssessment {
  if (typeof text !== 'string') {
    throw new SensitivityRouterError('assessSensitivity requires string text')
  }
  if (text.trim() === '') {
    return { tier: 'S0', categories: [], findings: [], reasons: [] }
  }

  const findingsByCategory = new Map<string, number>()
  const reasons: string[] = []
  let tier: SensitivityTier = 'S0'

  const record = (
    category: string,
    hitTier: SensitivityTier,
    count: number,
    reason: string
  ): void => {
    if (count <= 0) return
    findingsByCategory.set(category, (findingsByCategory.get(category) ?? 0) + count)
    reasons.push(reason)
    if (TIER_RANK[hitTier] > TIER_RANK[tier]) tier = hitTier
  }

  /* credential → S3 (mirrors the credential patterns used in the gateway) */
  const credentialCount =
    countMatches(text, /sk-[A-Za-z0-9_-]{16,}/gi) +
    countMatches(text, /AKIA[0-9A-Z]{16}/g) +
    countMatches(text, /ghp_[A-Za-z0-9]{20,}/g) +
    countMatches(text, /xox[baprs]-[A-Za-z0-9-]{10,}/g) +
    countMatches(
      text,
      /"?(api[_-]?key|access[_-]?token|client[_-]?secret|password|passwd|secret)"?\s*[:=]\s*"?[^\s"]{8,}/gi
    ) +
    countMatches(text, /\bBearer\s+[A-Za-z0-9._-]{16,}/gi) +
    countMatches(text, /-----BEGIN[ A-Z0-9]*PRIVATE KEY-----/gi)
  record(
    'credential',
    'S3',
    credentialCount,
    `Found ${credentialCount} credential pattern(s) — regulated secret material`
  )

  /* financial → S3: bank identifiers first so overlapping digit runs inside
     them are not double-counted as payment cards. */
  const bankMatches = [...text.matchAll(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/gi)]
  const bankSpans: Span[] = bankMatches.map((m) => ({
    start: m.index,
    end: m.index + m[0].length
  }))
  record(
    'financial',
    'S3',
    bankMatches.length,
    `Found ${bankMatches.length} bank account identifier(s) — regulated financial data`
  )

  const cardMatches = [...text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)].filter((m) => {
    const digits = digitsOf(m[0])
    if (digits.length < 13 || digits.length > 19) return false
    if (!luhnValid(digits)) return false
    return !overlapsAny({ start: m.index, end: m.index + m[0].length }, bankSpans)
  })
  const cardSpans: Span[] = cardMatches.map((m) => ({
    start: m.index,
    end: m.index + m[0].length
  }))
  record(
    'financial',
    'S3',
    cardMatches.length,
    `Found ${cardMatches.length} payment card number(s) — regulated financial data`
  )

  const nationalIdCount = countMatches(text, /\b\d{3}-\d{2}-\d{4}\b/g)
  record(
    'financial',
    'S3',
    nationalIdCount,
    `Found ${nationalIdCount} government identifier(s) — regulated financial data`
  )

  /* health → S3 only with an identifier marker, else S2 */
  const healthKeywordCount = countMatches(
    text,
    /\b(?:patients?|diagnos(?:is|es)|medical\s+records?|prescriptions?|blood\s+pressure|treating\s+physician)\b/gi
  )
  const hasHealthIdentifier =
    countMatches(text, /\bMRN\b|\brecord\s*#|\bDOB\b/gi) > 0
  if (healthKeywordCount > 0 && hasHealthIdentifier) {
    record(
      'health',
      'S3',
      healthKeywordCount,
      `Found ${healthKeywordCount} health keyword(s) combined with an identifier — regulated health data`
    )
  } else if (healthKeywordCount > 0) {
    record(
      'health',
      'S2',
      healthKeywordCount,
      `Found ${healthKeywordCount} health keyword(s) — sensitive health-related content`
    )
  }

  /* pii → S2 */
  const emailCount = countMatches(
    text,
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
  )
  record('pii', 'S2', emailCount, `Found ${emailCount} email address(es) — personal data`)

  const phoneCount = countPhoneNumbers(text, cardSpans)
  record('pii', 'S2', phoneCount, `Found ${phoneCount} phone number(s) — personal data`)

  const postalCount = countMatches(
    text,
    /\b\d{1,6}\s+[A-Za-z0-9.'-]+\s+(?:Street|Avenue|Road|Boulevard|Lane|Drive|Court|Place|Highway|Parkway|Terrace|St|Ave|Rd|Blvd|Ln|Dr|Ct|Pl|Hwy|Pkwy|Ter)\b\.?/gi
  )
  record(
    'pii',
    'S2',
    postalCount,
    `Found ${postalCount} postal address(es) — personal data`
  )

  /* internal → S1, except confidential / trade-secret markers → S2 */
  const internalHostCount = countMatches(
    text,
    /\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:internal|local)\b/gi
  )
  record(
    'internal',
    'S1',
    internalHostCount,
    `Found ${internalHostCount} internal hostname(s) — internal material`
  )

  const internalPathCount =
    countMatches(text, /\\\\[A-Za-z0-9._-]+\\[^\s"']*/g) +
    countMatches(text, /\/home\/[^\s"']+/g) +
    countMatches(text, /\b[A-Za-z]:\\Users\\[^\s"']*/gi)
  record(
    'internal',
    'S1',
    internalPathCount,
    `Found ${internalPathCount} internal path(s) — internal material`
  )

  const internalUseCount = countMatches(text, /\binternal[-\s]use(?:\s+only)?\b/gi)
  record(
    'internal',
    'S1',
    internalUseCount,
    `Found ${internalUseCount} internal-use marker(s) — internal material`
  )

  const confidentialCount =
    countMatches(text, /\bconfidential\b/gi) +
    countMatches(text, /\btrade\s+secret\b/gi)
  record(
    'internal',
    'S2',
    confidentialCount,
    `Found ${confidentialCount} confidential marker(s) — sensitive internal material`
  )

  return {
    tier,
    categories: [...findingsByCategory.keys()],
    findings: [...findingsByCategory.entries()].map(([category, count]) => ({
      category,
      count
    })),
    reasons
  }
}

/* ── Routing ───────────────────────────────────────────────────────────────── */

const TIER_LABEL: Record<SensitivityTier, string> = {
  S0: 'public',
  S1: 'internal',
  S2: 'sensitive',
  S3: 'regulated'
}

function categoryList(categories: readonly string[]): string {
  return categories.length > 0 ? ` (${categories.join(', ')})` : ''
}

export function routeRequest(
  text: string,
  opts: {
    policy?: RoutingPolicy
    localAvailable: boolean
    cloudAvailable?: boolean
    complexity?: 'simple' | 'hard'
  }
): RoutingDecision {
  const policy = resolvePolicy(opts.policy)
  if (
    opts.complexity !== undefined &&
    opts.complexity !== 'simple' &&
    opts.complexity !== 'hard'
  ) {
    throw new SensitivityRouterError(
      `Invalid routing options: unknown complexity "${String(opts.complexity)}"`
    )
  }
  const localAvailable = Boolean(opts.localAvailable)
  const cloudAvailable = opts.cloudAvailable !== false
  const assessment = assessSensitivity(text)
  const { tier, categories } = assessment
  const cats = categoryList(categories)
  const cloudAllowed = TIER_RANK[tier] <= TIER_RANK[policy.allowCloudAtTier]

  const decide = (
    route: RouteTarget,
    destination: string,
    explanation: string
  ): RoutingDecision => ({
    route,
    tier,
    categories: [...categories],
    destination,
    explanation,
    assessment
  })

  const localDecision = (): RoutingDecision =>
    decide(
      'local',
      policy.localModelRef,
      `${tier} ${TIER_LABEL[tier]} content${cats} detected — kept on the ` +
        `local model (${policy.localModelRef}); nothing was sent to the cloud.`
    )

  const cloudDecision = (): RoutingDecision =>
    decide(
      'cloud',
      policy.cloudModelRef,
      tier === 'S0'
        ? `S0 public content detected — sent to the cloud model ` +
            `(${policy.cloudModelRef}); no sensitive categories were found.`
        : `${tier} ${TIER_LABEL[tier]} content${cats} detected — sent to the ` +
            `cloud model (${policy.cloudModelRef}); sensitivity allows cloud ` +
            `routing at this tier.`
    )

  const blockDecision = (localUnavailable = false, note?: string): RoutingDecision =>
    decide(
      'block',
      'blocked',
      (localUnavailable
        ? `${tier} ${TIER_LABEL[tier]} content${cats} detected, but the local ` +
          `model is unavailable`
        : `${tier} ${TIER_LABEL[tier]} content${cats} detected, but no permitted ` +
          `destination is available`) +
        ` — blocked (fail closed); the data was NOT sent anywhere.` +
        (note ? ` ${note}` : '')
    )

  if (tier === 'S3') {
    return localAvailable ? localDecision() : blockDecision(true)
  }

  if (tier === 'S2') {
    if (policy.redactSensitiveForCloud && cloudAvailable) {
      return decide(
        'redacted-cloud',
        policy.cloudModelRef,
        `S2 sensitive content${cats} detected — sent to the cloud model ` +
          `(${policy.cloudModelRef}) only after redaction of ` +
          `${categories.join(', ')}; the caller performs the redaction and ` +
          `this decision carries no raw text.`
      )
    }
    if (localAvailable) return localDecision()
    return blockDecision(
      true,
      policy.redactSensitiveForCloud
        ? 'Cloud redaction is enabled, but no cloud model is available to receive it.'
        : 'Cloud redaction is not enabled for this profile (redactSensitiveForCloud), ' +
            'so S2 content cannot go to the cloud.'
    )
  }

  if (tier === 'S1') {
    if (opts.complexity === 'hard' && cloudAvailable && cloudAllowed) {
      return cloudDecision()
    }
    if (localAvailable) return localDecision()
    if (cloudAvailable && cloudAllowed) return cloudDecision()
    return blockDecision()
  }

  /* S0 */
  if (opts.complexity === 'simple') {
    if (localAvailable) return localDecision()
    return cloudAvailable ? cloudDecision() : blockDecision()
  }
  if (cloudAvailable) return cloudDecision()
  return localAvailable ? localDecision() : blockDecision()
}

/* ── Router with egress ledger ─────────────────────────────────────────────── */

const DEFAULT_MAX_LEDGER_ENTRIES = 10_000

export class SensitivityRouter {
  private readonly policy: ResolvedPolicy
  private readonly now: () => Date
  private readonly maxLedgerEntries: number
  private entries: EgressLedgerEntry[] = []

  constructor(opts?: { policy?: RoutingPolicy; now?: () => Date; maxLedgerEntries?: number }) {
    this.policy = resolvePolicy(opts?.policy)
    this.now = opts?.now ?? ((): Date => new Date())
    const cap = opts?.maxLedgerEntries ?? DEFAULT_MAX_LEDGER_ENTRIES
    if (!Number.isInteger(cap) || cap < 1) {
      throw new SensitivityRouterError('Invalid routing policy: maxLedgerEntries must be a positive integer')
    }
    this.maxLedgerEntries = cap
  }

  decide(
    text: string,
    opts: {
      localAvailable: boolean
      cloudAvailable?: boolean
      complexity?: 'simple' | 'hard'
    },
    /**
     * Per-call policy override (the `sensitivity_route` tool exposes
     * `redactSensitiveForCloud` this way). It changes this one decision and
     * its ledger row only; the router's configured policy is untouched.
     */
    policyOverride?: Partial<RoutingPolicy>
  ): RoutingDecision {
    const decision = routeRequest(text, {
      policy:
        policyOverride && Object.keys(policyOverride).length > 0
          ? { ...this.policy, ...policyOverride }
          : this.policy,
      localAvailable: opts.localAvailable,
      cloudAvailable: opts.cloudAvailable,
      complexity: opts.complexity
    })
    const at = this.now()
    if (!(at instanceof Date) || !Number.isFinite(at.getTime())) {
      throw new SensitivityRouterError('Sensitivity Router clock must return a valid Date')
    }
    this.entries.push({
      at: at.toISOString(),
      tier: decision.tier,
      route: decision.route,
      destination: decision.destination,
      categories: [...decision.categories],
      bytes: Buffer.byteLength(text, 'utf8')
    })
    // Bound the ledger: a long-lived router must not retain every decision
    // forever. Oldest entries drop first; summary() counts retained rows.
    if (this.entries.length > this.maxLedgerEntries) {
      this.entries.splice(0, this.entries.length - this.maxLedgerEntries)
    }
    return decision
  }

  ledger(): EgressLedgerEntry[] {
    return this.entries.map((entry) => ({
      ...entry,
      categories: [...entry.categories]
    }))
  }

  summary(): {
    total: number
    byRoute: Record<RouteTarget, number>
    byTier: Record<SensitivityTier, number>
  } {
    const byRoute: Record<RouteTarget, number> = {
      local: 0,
      cloud: 0,
      'redacted-cloud': 0,
      block: 0
    }
    const byTier: Record<SensitivityTier, number> = { S0: 0, S1: 0, S2: 0, S3: 0 }
    for (const entry of this.entries) {
      byRoute[entry.route] += 1
      byTier[entry.tier] += 1
    }
    return { total: this.entries.length, byRoute, byTier }
  }

  clearLedger(): void {
    this.entries = []
  }
}
