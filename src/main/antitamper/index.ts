/**
 * SelfImpulse anti-tamper - public surface.
 *
 * The tamper-evidence layers of the desktop shell, all first-party:
 *
 *  - manifest.ts       signed integrity manifests, streaming verifier, fs
 *                      walker and the runtime watchdog
 *  - canary.ts         canary tokens, honeypots, tamper-evident objects and
 *                      secret-cache wipes
 *  - antidebug.ts      inspector/environment/timing/stack detectors and the
 *                      IntegrityPolicy executor
 *  - license.ts        sealed machine-bound licenses, rollback watermark,
 *                      revocation parsing and the canary-wiped cache
 *  - obfuscation.ts    build-time string sealing, syntax gate and structural
 *                      fingerprint (control-flow flattening is documented,
 *                      not implemented - it needs an AST transform)
 *  - electron/         fuse plan, CSP builder, IPC allowlist guard,
 *                      webPreferences baseline and the assembled hardening
 *                      plan as typed data
 *
 * Process suitability: manifest fs helpers and the default machine signals
 * use node:fs / node:os and are MAIN PROCESS ONLY. Everything else runs
 * wherever the injected inputs come from.
 */

export {
  utf8,
  utf8Strict,
  toHex,
  fromHex,
  concat,
  writeU32be,
  writeU64be,
  readU32be,
  sha256,
  sha256Hex,
  domainHash,
  hmacSha256,
  constantTimeEqual,
  randomBytes
} from './crypto'

export {
  registerSignatureScheme,
  getSignatureScheme,
  registeredSignatureSchemeIds,
  DEFAULT_SIGNATURE_SCHEME_ID,
  generateSigningKeyPair,
  encodeSignatureBlob,
  decodeSignatureBlob,
  signMessage,
  verifyMessage,
  type SigningKeyPair,
  type SignatureScheme,
  type DecodedSignature
} from './signing'

export {
  MerkleTree,
  merkleLeaf,
  merkleNode,
  verifyMerkleProof,
  MERKLE_LEAF_DOMAIN,
  MERKLE_NODE_DOMAIN,
  type MerkleProof,
  type MerkleProofStep,
  type MerkleSide
} from './merkle'

export {
  buildManifest,
  inspectManifest,
  verifyManifest,
  verifyManifestFs,
  buildManifestFromDirectory,
  walkDirectory,
  protect,
  mapFileSource,
  manifestToBlob,
  parseManifestBlob,
  manifestCanonicalJson,
  manifestEntryLeaf,
  manifestFingerprint,
  isSafeManifestPath,
  MANIFEST_MAGIC,
  MANIFEST_VERSION,
  MANIFEST_HEADER_LEN,
  MANIFEST_SIGNATURE_DOMAIN,
  MANIFEST_ENTRY_DOMAIN,
  DEFAULT_MANIFEST_FILE_NAME,
  DEFAULT_VERIFY_CHUNK_BYTES,
  MAX_MANIFEST_BODY_BYTES,
  WATCHDOG_CANARY_ID,
  type IntegrityManifest,
  type ManifestEntry,
  type ManifestFileInput,
  type ManifestFileSource,
  type ManifestVerifyReport,
  type ManifestFailure,
  type ManifestFailureKind,
  type BuildManifestOptions,
  type InspectManifestOptions,
  type VerifyManifestFsOptions,
  type ProtectOptions,
  type ProtectHandle,
  type ParsedManifestBlob,
  type WatchdogTimer,
  type WalkDirectoryOptions
} from './manifest'

export {
  CanaryRegistry,
  tamperCanary,
  registerCacheWipe,
  licenseBypass,
  adminOverride,
  createHoneypotFeatureFlags,
  generateHoneypotApiPaths,
  checkHoneypotPath,
  createTamperEvidentObject,
  HONEYPOT_LICENSE_BYPASS_ID,
  HONEYPOT_ADMIN_OVERRIDE_ID,
  CANARY_VERSION,
  type CanaryToken,
  type CanaryKind,
  type CanaryTripEvent,
  type CanaryListener,
  type HoneypotFeatureFlags,
  type TamperEvidentOptions
} from './canary'

export {
  detectInspectorFlags,
  detectNodeOptions,
  detectRunAsNode,
  scanEnvironment,
  TimingDetector,
  StackDepthMonitor,
  probeStackDepth,
  IntegrityPolicy,
  createAntidebugRuntime,
  defaultTimingWorkUnit,
  clamp01,
  ANTIDEBUG_VERSION,
  ANTIDEBUG_CANARY_ID,
  type AntiDebugFinding,
  type AntiDebugKind,
  type TimingBaseline,
  type TimingDetectorOptions,
  type StackDepthOptions,
  type IntegrityPolicyOptions,
  type PolicyAction,
  type AntidebugRuntime,
  type AntidebugRuntimeOptions,
  type InspectEnv
} from './antidebug'

export {
  issueLicense,
  verifyLicense,
  hasFeature,
  requireFeature,
  licenseClaimsCanonicalJson,
  licenseBlob,
  parseLicenseBlob,
  machineFingerprint,
  defaultMachineSignals,
  fuzzySignalMatch,
  parseRevocationList,
  RollbackWatermark,
  memoryWatermarkPersistence,
  cacheVerifiedLicense,
  getCachedLicense,
  clearLicenseCache,
  cachedLicenseCount,
  LICENSE_MAGIC,
  LICENSE_BLOB_VERSION,
  LICENSE_HEADER_LEN,
  LICENSE_SIGNATURE_DOMAIN,
  LICENSE_TIERS,
  type LicenseClaims,
  type LicenseTier,
  type VerifiedLicense,
  type IssueLicenseOptions,
  type VerifyLicenseOptions,
  type ParsedLicenseBlob,
  type MachineSignals,
  type WatermarkPersistence
} from './license'

export {
  isTransformablePath,
  deriveFileKey,
  encryptStringLiteral,
  decryptStringLiteral,
  generateDecoderSource,
  structuralFingerprint,
  structuralFingerprintMatches,
  syntaxGate,
  checkCfgEligibility,
  describeSkippedTransforms,
  SEALED_STRING_PREFIX,
  STRING_SEAL_AAD,
  STRING_KEY_DOMAIN,
  STRING_ENCRYPT_MIN_LENGTH,
  CFG_MIN_STATEMENTS,
  CFG_MAX_STATEMENTS,
  OBFUSCATION_MODULE_VERSION,
  type SyntaxGateResult,
  type CfgEligibility,
  type SkippedTransform
} from './obfuscation'

// Electron hardening lives in ./electron/index so a host can import only it.
export * from './electron'
