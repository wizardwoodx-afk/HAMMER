/**
 * SelfImpulse — security primitives (main process).
 *
 * The one module everything else in the backend is allowed to trust for
 * cryptography, secret storage, sanitization and containment. It depends only
 * on `@shared/contracts`, Node builtins and the first-party ciphercore
 * address helpers.
 *
 * Public API:
 *
 * - **Hashing** — `sha256Hex(input)`, `canonicalHash(value)` (SHA-256 of
 *   the canonical JSON form), `hmacSha256(key, data)`.
 * - **Vault** — `Vault` (encrypted-at-rest secret store with an injectable
 *   Electron safeStorage adapter and an AES-256-GCM + scrypt file
 *   fallback): `init`, `set`, `get`, `delete`, `has`, `list` (metadata
 *   only, never plaintext), `status`; plus the `SafeStorageAdapter`
 *   interface for the OS-keychain seam.
 * - **SSRF guard** — `assertPublicUrl(url, opts?)`: scheme allowlist,
 *   blocked IPv4/IPv6 ranges, real DNS resolution with per-address checks,
 *   `allowHosts` trust list and a `allowPrivateRanges` escape hatch.
 * - **Redaction** — `redact(value)` (deep, shape-preserving walk),
 *   `redactText(text)` (25+ secret-shape detectors), `isLikelySecret(text)`.
 * - **Run tokens** — `RunTokenMinter` (HMAC-SHA256-authenticated tokens
 *   bound to a `run_…` id): `mint(runId)`, `verify(token)`; `RunToken`
 *   shape.
 * - **File locks** — `FileLock.acquire(lockPath, timeoutMs?)` /
 *   `release()`: advisory inter-process locks with staleness takeover and
 *   crash-safe semantics.
 * - **Clock** — `Clock`, `SystemClock`/`systemClock`, `ManualClock` (the
 *   injectable time source every defense primitive below runs on).
 * - **Rate limiting** — `TokenBucket`, `GcraLimiter`, `SlidingWindowLimiter`,
 *   `AdaptiveLimiter`, `KeyedRateLimiter` behind one `RateLimiter`
 *   interface; `subjectKey` for namespaced subjects and `rateLimitedError`
 *   for the typed rejection.
 * - **Injection detection** — `detectInjection(text, opts?)`: weighted
 *   multilingual/role/exfiltration/tool-abuse/hidden-unicode scoring layered
 *   over the content guard's contextual patterns.
 * - **WAF** — `WafRuleSet.compile(rules)` + `WafEngine.evaluate(request)`:
 *   staged rules, linted regexes, bounded execution, full trace; plus the
 *   `baselineWafRules` starter set.
 * - **Anomaly** — `EwmaBaseline` and `AnomalyDetector` (multi-metric
 *   z-score + rolling percentile per subject).
 * - **Containment** — `KillSwitchRegistry` (scoped hard gates) and
 *   `LockdownCoordinator` (the normal → restricted → lockdown → sealed
 *   ladder with windowed triggers and proof-gated de-escalation).
 * - **Challenges** — `PowService` (SHA-256 proof of work with an
 *   expiry/attempt/replay ledger) and `Tarpit` (staged progressive delays).
 * - **Security events** — `ThreatBus` (redacting typed pub/sub with an
 *   audit sink) and `CorrelationEngine` (windowed multi-event rules).
 * - **Path sandbox** — `checkSandboxPath(input, policy)` /
 *   `resolveSandboxPath`: pure virtual containment (layered decoding,
 *   Windows name quirks, reserved devices, symlink table) complementing the
 *   filesystem-aware resolver in `src/main/security.ts`.
 *
 * Everything else in this module's files is internal and must not be
 * imported outside `src/main/security`.
 */

export { sha256Hex, canonicalHash, hmacSha256 } from './hashing'

export type { SafeStorageAdapter, VaultOptions, VaultEntrySummary, VaultStatus } from './vault'
export { Vault } from './vault'

export { assertPublicUrl } from './ssrf'

export { redact, redactText, isLikelySecret } from './redaction'

export type { RunToken } from './tokens'
export { RunTokenMinter } from './tokens'

export { FileLock } from './lock'

export type { Clock } from './clock'
export { ManualClock, resolveClock, SystemClock, systemClock } from './clock'

export {
  AdaptiveLimiter,
  GcraLimiter,
  KeyedRateLimiter,
  rateLimitedError,
  SlidingWindowLimiter,
  subjectKey,
  TokenBucket
} from './rateLimit'
export type {
  AdaptiveOptions,
  AdaptiveStats,
  GcraOptions,
  GcraResult,
  KeyedRateLimiterOptions,
  LimiterSpec,
  RateLimitKind,
  RateLimitResult,
  RateLimiter,
  SlidingWindowOptions,
  SubjectKind,
  TokenBucketOptions
} from './rateLimit'

export { detectInjection, isInjectionBlocked, MAX_INJECTION_SCAN_CODEPOINTS } from './injection'
export type {
  InjectionAction,
  InjectionFinding,
  InjectionLayer,
  InjectionOptions,
  InjectionRule,
  InjectionVerdict
} from './injection'

export {
  assertSafeRegexSource,
  baselineWafRules,
  createBaselineWafEngine,
  WAF_STAGE_ORDER,
  WafEngine,
  WafRuleSet
} from './waf'
export type {
  WafAction,
  WafContext,
  WafDecision,
  WafEngineOptions,
  WafMatch,
  WafRequest,
  WafRule,
  WafStage,
  WafTarget,
  WafTraceEntry
} from './waf'

export { AnomalyDetector, EwmaBaseline, METRIC_KINDS } from './anomaly'
export type { AnomalyLevel, AnomalyPolicy, AnomalyScore, EwmaOptions, MetricKind } from './anomaly'

export { KillSwitchRegistry, LockdownCoordinator, LOCKDOWN_ORDER } from './lockdown'
export type {
  KillSwitchListener,
  KillSwitchOptions,
  KillSwitchScope,
  KillSwitchStatus,
  LockdownAuditHook,
  LockdownEffects,
  LockdownLevel,
  LockdownOptions,
  LockdownTransition,
  LockdownTrigger
} from './lockdown'

export {
  difficultyForTarget,
  expectedHashes,
  leadingZeroBits,
  PowService,
  powDigest,
  Tarpit
} from './challenge'
export type {
  PowChallenge,
  PowIssueOptions,
  PowRejectReason,
  PowSolution,
  PowVerification,
  TarpitOptions,
  TarpitStrike
} from './challenge'

export { CorrelationEngine, ThreatBus } from './threatBus'
export type {
  AuditSink,
  CorrelationEngineOptions,
  CorrelationHandler,
  CorrelationRule,
  CorrelationTrigger,
  SecurityEvent,
  SecurityEventInput,
  SecurityEventKind,
  SecurityEventListener,
  SubscriptionFilter,
  ThreatBusOptions
} from './threatBus'

export { checkSandboxPath, decodeLayered, normalizeSegments, resolveSandboxPath } from './pathSandbox'
export type { DecodeOutcome, NormalizedSegments, SandboxPathPolicy, SandboxPathReason, SandboxPathVerdict } from './pathSandbox'
