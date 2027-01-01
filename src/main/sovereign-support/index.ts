/**
 * SelfImpulse — sovereign-support barrel.
 *
 * The adapted helpers the ported sovereign plane needs from the host app:
 * atomic filesystem primitives, the versioned atomic JSON document, canonical
 * contract primitives, percentiles, DLP detectors and the sovereign data
 * root.
 */
export { AtomicJsonFile } from './atomic-json'
export {
  SI_FILE_VERSION,
  assertJsonSafe,
  assertNonEmptyString,
  atomicWriteFile,
  describeError,
  ensureDir,
  fsyncDir,
  isNodeError,
  isRecord,
  nowIso,
  quarantineFile,
  quarantineRange,
  storageWriteError
} from './fs-utils'
export { median, p90, p99, quantile, sortedNumeric } from './percentiles'
export { scanText } from './dlp-detectors'
export type { DlpFinding } from './dlp-detectors'
export { resolveSovereignRoot, sovereignStoreDir, SOVEREIGN_DATA_ENV, PROFILE_DATA_ENV } from './paths'
