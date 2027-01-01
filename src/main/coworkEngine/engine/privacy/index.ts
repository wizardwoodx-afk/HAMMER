// Privacy and data-governance barrel.
//
// Evaluation order of the data-minimization pipeline:
//   1. detect    pii/detectors
//   2. policy    policy-engine      (first match wins, fail closed on bad rows)
//   3. consent   consent            (purpose-scoped, revocable grants)
//   4. redact    pii/redactor
//   5. ledger    scanLedger port    (findings stored without raw values)
//   6. retain    retention
//
// privacyGuard is the enforcement funnel read and egress paths call. fieldCrypto
// and keyRotation protect structured sensitive columns; threatModel exposes the
// documented security posture. Detection and redaction come from the pii module.

// Detection
export {
  detectAll,
  DETECTORS,
  DETECTOR_META,
  luhnValid,
  ibanMod97Valid,
  abaChecksumValid,
  piiDetectors,
} from './pii/detectors'
export type { PiiConfidence, PiiDetector, PiiFinding } from './pii/detectors'

// Redaction
export { redactor, maskValue, redactText, redactRecord, riskTierForFindings } from './pii/redactor'
export type { RedactTextOptions, RedactTextResult, RedactRecordResult } from './pii/redactor'

// Policy-as-code
export { policyEngine, matchGlob, matchPrincipal, ensurePoliciesSeeded } from './policy-engine'
export type {
  PolicyEvaluationInput,
  PolicyDecisionOutcome,
  PolicyUpsertInput,
  PolicyView,
} from './policy-engine'

// Consent
export { consent, consentError, consentRegistry } from './consent'
export type { ConsentGrantInput, ConsentGrantView, ConsentCheckResult } from './consent'

// Retention and erasure
export { retention } from './retention'
export type { SweepOutcome, RetentionPolicyView, RetentionUpsertInput, EraseOutcome } from './retention'

// Enforcement funnel
export { privacyGuard } from './privacy-guard'
export type {
  ToolOutputScanResult,
  EgressScanResult,
  MemoryWriteScanResult,
  ComposioScanResult,
} from './privacy-guard'

// Field-level encryption and key lifecycle
export { fieldCrypto, fieldMasterKeyFingerprint } from './field-crypto'
export {
  keyRotation,
  keyRotationRequiredError,
  currentKeyId,
  rotateEnvelopesInRecord,
  rotateFieldEnvelopes,
  rotateVaultEnvelopes,
  rotationStatus,
  ROTATION_CADENCE_MS,
} from './key-rotation'
export type { VaultRotationReport, RotationStatus } from './key-rotation'

// Security posture
export { threatModel, threatSurface, controlById, threatById, THREAT_CATALOG, CONTROL_CATALOG } from './threat-model'
export type {
  ThreatEntry,
  ThreatCategory,
  ControlEntry,
  ControlKind,
  ThreatSurfaceReport,
} from './threat-model'

// Bootstrap
export { ensurePrivacySeeded } from './seed'

// Composition: ports, adapters and the bundled in-memory binding
export {
  bindPrivacy,
  unbindPrivacy,
  bindInMemoryPrivacy,
  createInMemoryPrivacyRepositories,
  createInMemoryVault,
  privacyRepositories,
  privacyVault,
  systemClock,
} from './types'
export type {
  PrivacyRepositories,
  PrivacyBinding,
  InMemoryPrivacyRepositories,
  PrivacySeed,
  VaultPort,
  Clock,
} from './types'
export { domainError, Errors, isDomainError, err, ok } from './types'
export type { Result, DomainError, ErrorCode } from './types'
