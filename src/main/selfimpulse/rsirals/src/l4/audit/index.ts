/** Barrel for the L4 audit module (signed lineage, tamper evidence, rollback). */
export {
  TamperEvidentLog,
  L4_LOG_KINDS,
  type TamperEvidentEntry,
  type AppendInput,
  type VerifyResult,
  type L4LogKind,
} from './tamper-log.js';
export {
  computeChainHash,
  signChainHash,
  verifyRecord,
  verifyLineage,
  exportLineageManifest,
  LINEAGE_GENESIS,
} from './lineage-chain.js';
export { RollbackManager, type RollbackResult } from './rollback.js';
export {
  AttestationBuilder,
  describeChampion,
  type AttestationReport,
  type AttestationInput,
} from './attestation.js';
