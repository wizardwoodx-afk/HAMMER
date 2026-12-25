/**
 * Sandbox barrel: process isolation, resource limits, fs allowlist,
 * escape detection.
 */
export { WorkerSandbox } from './worker-sandbox.js';
export type { SandboxRunResult, WorkerSandboxOptions } from './worker-sandbox.js';
export { FsAllowlist, canonicalizePath, isWithin } from './fs-allowlist.js';
export type { FsRoot } from './fs-allowlist.js';
export { validateLimits, ulimitPreamble, capOutput, sanitizeEnv } from './limits.js';
export type { ResourceLimits } from './limits.js';
export { EscapeDetector, scanCommand, scanRedirections } from './escape-detection.js';
export type { EscapeSignal, EscapeSignalType } from './escape-detection.js';
export { NetworkGuard, hostMatches, extractHost, extractEgressCandidates } from './network-guard.js';
export type { EgressRule, EgressDecision, NetworkGuardOptions } from './network-guard.js';
export { manifestFor, shellPreamble, systemdScopeArgs, assertProfileSafe } from './hardening-profile.js';
export type { HardeningProfile, HardeningManifest } from './hardening-profile.js';
export { SandboxPolicyError } from '../errors.js';
