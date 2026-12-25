/**
 * SelfImpulse — ciphercore, the encryption and information-security core.
 *
 * Everything that makes "the data does not leave, and data at rest is
 * ciphertext" a property of the system rather than a promise:
 *
 * - **AEAD** (`aead.ts`) — AES-256-GCM, ChaCha20-Poly1305 and
 *   XChaCha20-Poly1305 (pure-TS HChaCha20) plus the `SIF1` streaming
 *   frame with per-chunk tags.
 * - **KDF** (`kdf.ts`) — HKDF-SHA-512 domain separation, scrypt for
 *   passphrase factors, PBKDF2 fallback, and a real passphrase strength
 *   estimator that gates master-key creation.
 * - **Key hierarchy** (`hierarchy.ts`) — master key with keychain +
 *   passphrase factors, per-domain KEKs, versioned DEK ring, envelope
 *   encryption, rotation, and crypto-shredding via `destroyScope`.
 * - **Recovery** (`ssss.ts`) — Shamir 2-of-3 secret sharing over GF(256)
 *   with kit MACs, printed to the recovery sheet.
 * - **Tamper evidence** (`tamper.ts`) — HMAC-chained, Ed25519-segment-
 *   signed append-only logs with truncation anchors.
 * - **Secure channel** (`channel.ts`) — X25519 + double-ratchet E2EE
 *   between renderer and main with a bounded replay window.
 * - **Credential surrogation** (`surrogate.ts`) — scoped, quota'd, expiring
 *   grants; the model requests actions, never secret values.
 * - **Taint tracking** (`taint.ts`) — provenance labels and deterministic
 *   information-flow control at the sinks that matter.
 * - **Egress control** (`egress.ts`) — destination-complete policy
 *   engine: model APIs, remote MCP, browser, shell, integrations,
 *   updates, telemetry; default deny; DNS-checked; break-glass expiry.
 * - **File safety** (`filesafe.ts`) — `SIFE1` streaming file encryption
 *   with deterministic encrypted filenames.
 * - **Encrypted persistence** (`securestore.ts`) — encrypted JSON
 *   documents, encrypted event logs, HMAC blind indexes.
 * - **Deletion** (`shred.ts`) — multi-pass secure wipe for rotational
 *   media, crypto-shredding for backups, retention sweeping, DSAR queue.
 * - **Posture** (`posture.ts`) — the lethal-trifecta evaluation, the
 *   seven-question deployment checklist, and a scored report.
 *
 * Module dependency contract: ciphercore imports only `@shared/sovereign`
 * and Node builtins (`node:crypto`, `node:fs/promises`, `node:path`,
 * `node:dns`, plus the in-module `netaddr.ts` address helpers). Every other module in the
 * backend reaches encryption through this facade — raw `createCipheriv`
 * calls elsewhere are forbidden by the conventions.
 */

export { WIDTH, concat, u32le, u64le, readU32le, readU64le, ByteCursor, constantTimeEqual, zeroize, ScopedSecret, SecretBytes, toHex, fromHex, toB64Url, fromB64Url, utf8, fromUtf8, xorBytes, splitFixed, lexCompare, startsWith, isAllZero } from './bytes'
export { hchacha20, chacha20Block, expandKeyStream, SIGMA_WORDS } from './hchacha20'
export { DOMAIN_TAG, createIncremental, domainHash, domainHash256, domainHash512, hashBytes, hashOutputBytes, hmacSha256, hmacSha512, keyFingerprint, safetyNumber, type HashAlg, type IncrementalHash } from './hash'
export { MerkleTree, merkleRootHex, type MerkleProof } from './merkle'
export { NONCE, randomBytes, randomChoice, randomId, randomInt, randomToken, shuffled, uuidV7 } from './random'
export { DhRatchet, RATCHET_HEADER_BYTES, SymmetricRatchet, decodeRatchetHeader, encodeRatchetHeader, x25519Dh, type DhFunction, type DhKeyPair, type RatchetHeader, type RatchetStateSnapshot } from './ratchet'
export {
  AEAD_INFO,
  CHUNK_FLAG_FINAL,
  DEFAULT_CHUNK_BYTES,
  FRAME_MAGIC,
  MAX_CHUNK_BYTES,
  StreamingOpen,
  StreamingSeal,
  contextAad,
  decodeContextAad,
  freshNonceBytes,
  open as openAead,
  parseFrameHeader,
  parseSealedBox,
  sealedBoxesEqual,
  seal as sealAead,
  serializeSealedBox,
  streamingOpen,
  streamingSeal,
  verifyBoxShape,
  type AeadId,
  type FrameHeader,
  type OpenedChunk,
  type SealedBox,
  type StreamAeadId
} from './aead'
export {
  KDF_INFO,
  KEY_VERSION_CURRENT,
  SUBKEY_LABELS,
  defaultParamsFor,
  deriveSubkey,
  deriveSubkeys,
  deriveWithParams,
  hkdfSha256,
  hkdfSha512,
  pbkdf2Derive,
  passphraseStrength,
  randomSalt,
  scryptDerive,
  verifyDerived,
  verifyWithParams,
  type KdfId,
  type KdfParams,
  type PassphraseVerdict,
  type SubkeyLabel
} from './kdf'
export {
  DOMAINS,
  DEFAULT_MASTER_POLICY,
  ENVELOPE_VERSION,
  KeyManager,
  deriveDomainKek,
  parseKid,
  type DomainId,
  type Envelope,
  type KeyManagerOptions,
  type MasterKeyPolicy,
  type MasterSource,
  type MasterStatus,
  type UnlockResult
} from './hierarchy'
export {
  SHARE_VERSION,
  combineShares,
  formatShare,
  gfSelfCheck,
  parseShare,
  splitSecret,
  verifyShare,
  type Share
} from './ssss'
export {
  DEFAULT_SEAL_EVERY,
  LOG_VERSION,
  TamperLog,
  canonicalSeal,
  chainDigest,
  ed25519PublicFromRaw,
  InMemoryAuditKeys,
  type AuditKeySource,
  type LogEntry,
  type SealRecord,
  type VerifyFinding,
  type VerifyReport
} from './tamper'
export {
  CHANNEL_MAGIC,
  MAX_SKIPPED_KEYS,
  REPLAY_WINDOW,
  SecureChannelMain,
  deriveTranscriptHash,
  ratchetStep,
  verifyTranscriptSig,
  type ChannelHello,
  type ChannelMessage,
  type ChannelOpenResult
} from './channel'
export {
  SURROGATE_PREFIX,
  SurrogateAuthority,
  TTL_MS_DEFAULT,
  USE_CEILING,
  deriveMintKey,
  type RedemptionContext,
  type RedemptionResult,
  type SurrogateGrant,
  type SurrogateRequest
} from './surrogate'
export {
  SINK_DOC,
  SINK_POLICY,
  TaintTracker,
  heuristicUntrusted,
  mergeLabels,
  toolOutput,
  webContentLabel,
  webInferred,
  type SinkClass,
  type TaintLabel,
  type TaintSpan,
  type TrackedString
} from './taint'
export {
  addressKind,
  addressMatchesCidr,
  addressRange,
  isValidAddress,
  parseAddress,
  parseCidr,
  type ParsedAddress,
  type ParsedCidr
} from './netaddr'
export {
  DEFAULT_RULES,
  EGRESS_DOC,
  EGRESS_SURFACES,
  EgressAuthority,
  evaluateHost,
  matchHostPattern,
  normalizeHost,
  type EgressDecision,
  type EgressRule,
  type EgressSurface
} from './egress'
export {
  SIFE_MAGIC,
  SIFE_VERSION,
  FileSafe,
  decryptName,
  encryptedName,
  parseSifeHeader,
  readEncryptedFile,
  removeEncryptedFile,
  sifeHeaderLength,
  verifyEncryptedFile,
  writeEncryptedFile,
  type SifeHeader
} from './filesafe'
export {
  SECURE_STORE_VERSION,
  BlindIndex,
  EncryptedEventLog,
  EncryptedJsonFile,
  envelopeToWire,
  normalizeIndexTerm,
  wireToEnvelope,
  type EncryptedDocument,
  type EncryptedEventRow,
  type EnvelopeKeySource,
  type WireEnvelope
} from './securestore'
export {
  RETENTION_DEFAULTS,
  CryptoShredder,
  DsarQueue,
  RetentionSweeper,
  SecureWipe,
  WIPE_PATTERNS,
  wipeDirectory,
  wipeFile,
  type DsarRequest,
  type DsarStatus,
  type RetainedObject,
  type RetentionClass,
  type ShredResult,
  type WipeMode
} from './shred'
export {
  POSTURE_CHECKS,
  POSTURE_DOC,
  POSTURE_WEIGHTS,
  PostureChecklist,
  assertPostureFloor,
  evaluateTrifecta,
  postureScore,
  type LethalTrifecta,
  type PostureCheck,
  type PostureCheckId,
  type PostureFacts,
  type PostureOutcome,
  type PostureReport,
  type TrifectaReport
} from './posture'
