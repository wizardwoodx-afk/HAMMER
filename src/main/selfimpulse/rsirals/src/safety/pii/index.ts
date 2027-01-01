/**
 * PII barrel: pattern catalogue, detection/redaction pipeline,
 * data minimization, right-to-erasure.
 */
export { DEFAULT_PII_PATTERNS, luhnValid, ibanValid, ssnValid, looksLikePersonName } from './patterns.js';
export type { PiiPattern, PiiCategory } from './patterns.js';
export { PiiRedactor, detectPii, pseudonymize, minimizeRecord } from './redactor.js';
export type { PiiFinding, RedactionResult, RedactorOptions } from './redactor.js';
export { ErasurePipeline } from './erasure.js';
export type { ErasureCertificate, ErasureLocation, ErasureStoreResult } from './erasure.js';
export { jsonlErasableAdapter, MemoryMutableRecordStore, ErasureCertificateChain } from './store-adapters.js';
export type { PurgeStrategy, JsonlStoreAdapterOptions, MutableRecordStore, ChainCertificateEntry } from './store-adapters.js';
