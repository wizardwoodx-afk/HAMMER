/**
 * src/security/index.ts — The Security plane barrel + service wiring (§13).
 *
 * `createSecurityService` assembles the contract-level `SecurityService`
 * (taint, injection, secrets, circuits) over the modules in this folder,
 * plus the quarantine store (§13 row 2) which the Evolution Plane and
 * the container use directly. Everything the service needs (clock,
 * breaker tunables, quarantine bar) is INJECTED — no hidden globals.
 */

import type { RsClock, SecurityService, SourceClass } from '../types';
import { taintOf } from './taint';
import { canBecomeInstruction, scanForInjection, scanUntrustedContent } from './injection';
import type { InjectionScanResult, UntrustedContentKind } from './injection';
import { redactSecrets, scanForSecrets } from './secrets';
import type { SecretScanResult } from './secrets';
import { CircuitBreakerRegistry } from './circuits';
import type { CircuitBreakerOptions, CircuitRouting, CircuitStats, CircuitStatus } from './circuits';
import { QuarantineStore } from './quarantine';
import type { QuarantineOptions } from './quarantine';

/** Everything the security service accepts from the container. */
export interface SecurityDeps {
  readonly clock: RsClock;
  readonly circuits?: CircuitBreakerOptions;
  readonly quarantine?: QuarantineOptions;
}

/** The assembled SecurityService with its sub-services exposed. */
export interface SecurityServiceImpl extends SecurityService {
  /** The per model/tool breaker registry (§14 approved fallbacks). */
  readonly circuitRegistry: CircuitBreakerRegistry;
  /** The poisoned-experience quarantine store (§13 row 2). */
  readonly quarantine: QuarantineStore;
  /** Tool output / page content / file content — identical scan (I7). */
  scanUntrusted(kind: UntrustedContentKind, content: string): InjectionScanResult;
  /** Record a failed call against a key (counts toward tripping). */
  recordFailure(key: string, reason: string): void;
  /** Approved fallback routing for a key. */
  resolveTarget(key: string): CircuitRouting;
  /** Live breaker facts. */
  circuitStats(key: string): CircuitStats;
}

/** Assemble the SecurityService over the §13 modules. */
export function createSecurityService(deps: SecurityDeps): SecurityServiceImpl {
  const circuitRegistry = new CircuitBreakerRegistry({ clock: deps.clock, ...deps.circuits });
  const quarantine = new QuarantineStore({ clock: deps.clock, ...deps.quarantine });
  return {
    circuitRegistry,
    quarantine,
    taintOf(sources: readonly SourceClass[]): SourceClass {
      return taintOf(sources);
    },
    scanForInjection(content: string): InjectionScanResult {
      return scanForInjection(content);
    },
    scanUntrusted(kind: UntrustedContentKind, content: string): InjectionScanResult {
      return scanUntrustedContent(kind, content);
    },
    canBecomeInstruction(source: SourceClass): boolean {
      return canBecomeInstruction(source);
    },
    redact(content: string): string {
      return redactSecrets(content);
    },
    scanForSecrets(content: string): SecretScanResult {
      return scanForSecrets(content);
    },
    circuitState(key: string): CircuitStatus {
      return circuitRegistry.circuitState(key);
    },
    tripCircuit(key: string, reason: string): void {
      circuitRegistry.tripCircuit(key, reason);
    },
    recordSuccess(key: string): void {
      circuitRegistry.recordSuccess(key);
    },
    recordFailure(key: string, reason: string): void {
      circuitRegistry.recordFailure(key, reason);
    },
    resolveTarget(key: string): CircuitRouting {
      return circuitRegistry.resolveTarget(key);
    },
    circuitStats(key: string): CircuitStats {
      return circuitRegistry.stats(key);
    },
  };
}

export { taintOf, deriveTaint, skillCandidateTaint, requiresQuarantine, isTrustedAuthorship, observationTaint, rankOf, atLeastAsTrusted, TRUST_ORDER, DERIVATION_TABLE } from './taint';
export type { DerivationProduct, DerivationRule } from './taint';
export { INJECTION_PATTERNS, INJECTION_CLASSES, UNTRUSTED_CONTENT_KINDS, scanForInjection, scanUntrustedContent, scanBatch, canBecomeInstruction, judgeObservation, INSTRUCTION_ELIGIBILITY } from './injection';
export type { InjectionBatchResult, InjectionClass, InjectionPattern, InjectionScanResult, InjectionVerdict, UntrustedContentKind } from './injection';
export { SECRET_PATTERNS, redactSecrets, redact, redactRecord, valueIsClean, scanForSecrets, activationSecretGate, redactionMarker } from './secrets';
export type { SecretKind, SecretPattern, SecretScanResult } from './secrets';
export {
  INJECTION_FAMILIES, SEVERITIES, PACKS_BY_FAMILY, EXTRA_INJECTION_PATTERNS, I7_CROSS_REF,
  FAMILY_DESCRIPTIONS, patternCount, allPatterns, patternsOfFamily, familyCounts, severityOf,
  familyOf, maxSeverityOf, combinedScanTable, scanWithPacks, packSummary, packCoverageCheck,
  patternSourceOf,
} from './pattern-packs';
export type { InjectionFamily, InjectionSeverity, InjectionPackPattern, PackFinding, PackScanResult, FamilySummary } from './pattern-packs';
export {
  SECRET_FAMILIES, REDACTION_ACTIONS, SECRETS_PACKS, secretPatternCount, allSecretPatterns,
  secretFamilyCounts, buildSecretsAlternation, redactionMarkerFor, redactionActionForFamily,
  redactionActionForMatch, scanBeforeActivationSet, scanForPackSecrets, redactWithPacks,
  activationGateWithPacks, activationGateCombined, secretsCoverageCheck, redactPacksThenEngine,
} from './secrets-patterns';
export type { SecretFamily, RedactionAction, SecretTokenPattern, SecretPackScanResult } from './secrets-patterns';
export { CircuitBreaker, CircuitBreakerRegistry, createCircuitRegistry, DEFAULT_CIRCUIT_CONFIG } from './circuits';
export type { CircuitBreakerOptions, CircuitBreakerConfig, CircuitRouting, CircuitStats, CircuitStatus } from './circuits';
export { QuarantineStore, createQuarantineStore, DEFAULT_MIN_INDEPENDENT_SOURCES } from './quarantine';
export type { CorroborateInput, QuarantineContribution, QuarantineHoldInput, QuarantineItemState, QuarantineOptions, QuarantineReleaseCheck, QuarantineRevocationHook, QuarantinedItem } from './quarantine';
