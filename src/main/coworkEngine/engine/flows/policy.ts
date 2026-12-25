// Flow policy resolution and the loopback-first egress gate.

/**
 * Two layers, deliberately separated:
 *
 * 1. A per-flow draft policy is clamped by the engine config. A flow may only
 *    tighten what the platform permits — lower its own timeout, shorten its
 *    own retention — never exceed the platform ceiling.
 * 2. The egress gate is fail-closed: only http/https, no URL credentials, and
 *    loopback hosts are always allowed. Non-loopback hosts require both an
 *    install-wide posture that permits them and an explicit allowlist match.
 */

import type { Millis } from './types';
import type { FlowPolicyDraft, FlowValidationIssue } from './types';
import { hostMatchesGlob } from './glob';

/** Effective engine configuration; callers supply explicit overrides. */
export interface FlowsEngineConfig {
  readonly maxNodesPerFlow: number;
  readonly maxDelayNodeMs: Millis;
  readonly maxTriggersPerFlow: number;
  readonly maxJitterMs: Millis;
  readonly maxDebounceMs: Millis;
  readonly maxNodeTimeoutMs: Millis;
  readonly maxRetriesCap: number;
  readonly defaultNodeTimeoutMs: Millis;
  readonly defaultPerFlowMaxConcurrentRuns: number;
  readonly perFlowMaxConcurrentRunsCap: number;
  readonly backoffBaseMs: Millis;
  readonly backoffCapMs: Millis;
  readonly runRetentionMs: Millis;
  readonly startJitterMs: Millis;
  readonly egressMode: 'loopback-only' | 'allowlist' | 'open';
  readonly egressAllowlist: readonly string[];
  readonly cronHorizonDays: number;
  readonly globalMaxConcurrentRuns: number;
  readonly runNodeParallelism: number;
  readonly sweepIntervalMs: Millis;
}

/** Defaults for a local single-workstation engine. */
export const DEFAULT_FLOWS_CONFIG: FlowsEngineConfig = Object.freeze({
  maxNodesPerFlow: 200,
  maxDelayNodeMs: 24 * 60 * 60 * 1000,
  maxTriggersPerFlow: 16,
  maxJitterMs: 60_000,
  maxDebounceMs: 5 * 60_000,
  maxNodeTimeoutMs: 5 * 60_000,
  maxRetriesCap: 8,
  defaultNodeTimeoutMs: 30_000,
  defaultPerFlowMaxConcurrentRuns: 4,
  perFlowMaxConcurrentRunsCap: 16,
  backoffBaseMs: 250,
  backoffCapMs: 30_000,
  runRetentionMs: 30 * 24 * 60 * 60 * 1000,
  startJitterMs: 0,
  egressMode: 'loopback-only',
  egressAllowlist: Object.freeze([]),
  cronHorizonDays: 366,
  globalMaxConcurrentRuns: 32,
  runNodeParallelism: 8,
  sweepIntervalMs: 5 * 60_000,
});

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  const n = Math.round(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** Resolve explicit overrides over defaults, clamping every field. */
export function resolveFlowsConfig(overrides?: Partial<FlowsEngineConfig>): FlowsEngineConfig {
  const d = DEFAULT_FLOWS_CONFIG;
  const mode =
    overrides?.egressMode === 'allowlist' || overrides?.egressMode === 'open'
      ? overrides.egressMode
      : d.egressMode;
  return Object.freeze({
    maxNodesPerFlow: clampInt(overrides?.maxNodesPerFlow, d.maxNodesPerFlow, 1, 10_000),
    maxDelayNodeMs: clampInt(overrides?.maxDelayNodeMs, d.maxDelayNodeMs, 0, 365 * 24 * 60 * 60 * 1000),
    maxTriggersPerFlow: clampInt(overrides?.maxTriggersPerFlow, d.maxTriggersPerFlow, 1, 128),
    maxJitterMs: clampInt(overrides?.maxJitterMs, d.maxJitterMs, 0, 3_600_000),
    maxDebounceMs: clampInt(overrides?.maxDebounceMs, d.maxDebounceMs, 0, 3_600_000),
    maxNodeTimeoutMs: clampInt(overrides?.maxNodeTimeoutMs, d.maxNodeTimeoutMs, 1, 86_400_000),
    maxRetriesCap: clampInt(overrides?.maxRetriesCap, d.maxRetriesCap, 0, 64),
    defaultNodeTimeoutMs: clampInt(overrides?.defaultNodeTimeoutMs, d.defaultNodeTimeoutMs, 1, d.maxNodeTimeoutMs),
    defaultPerFlowMaxConcurrentRuns: clampInt(
      overrides?.defaultPerFlowMaxConcurrentRuns,
      d.defaultPerFlowMaxConcurrentRuns,
      1,
      128,
    ),
    perFlowMaxConcurrentRunsCap: clampInt(overrides?.perFlowMaxConcurrentRunsCap, d.perFlowMaxConcurrentRunsCap, 1, 512),
    backoffBaseMs: clampInt(overrides?.backoffBaseMs, d.backoffBaseMs, 1, d.backoffCapMs),
    backoffCapMs: clampInt(overrides?.backoffCapMs, d.backoffCapMs, 1, 3_600_000),
    runRetentionMs: clampInt(overrides?.runRetentionMs, d.runRetentionMs, 3_600_000, 365 * 24 * 60 * 60 * 1000),
    startJitterMs: clampInt(overrides?.startJitterMs, d.startJitterMs, 0, d.maxJitterMs),
    egressMode: mode,
    egressAllowlist: Object.freeze(
      (overrides?.egressAllowlist ?? d.egressAllowlist)
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map((entry) => entry.trim().toLowerCase())
        .slice(0, 64),
    ),
    cronHorizonDays: clampInt(overrides?.cronHorizonDays, d.cronHorizonDays, 1, 3650),
    globalMaxConcurrentRuns: clampInt(overrides?.globalMaxConcurrentRuns, d.globalMaxConcurrentRuns, 1, 1024),
    runNodeParallelism: clampInt(overrides?.runNodeParallelism, d.runNodeParallelism, 1, 128),
    sweepIntervalMs: clampInt(overrides?.sweepIntervalMs, d.sweepIntervalMs, 10_000, 3_600_000),
  });
}

/** Effective policy a compiled flow runs under; all values clamped. */
export interface ResolvedFlowPolicy {
  readonly maxConcurrentRuns: number;
  readonly nodeTimeoutMs: Millis;
  readonly maxRetries: number;
  readonly backoffBaseMs: Millis;
  readonly backoffCapMs: Millis;
  readonly runRetentionMs: Millis;
  readonly egressMode: 'loopback-only' | 'allowlist';
  readonly egressAllowlist: readonly string[];
  readonly triggerJitterMs: Millis;
}

/** Clamp a per-flow draft over the global config. */
export function resolveFlowPolicy(draft: FlowPolicyDraft | undefined, config: FlowsEngineConfig): ResolvedFlowPolicy {
  const p = draft ?? {};
  const clampList = (values: readonly string[] | undefined): readonly string[] =>
    values === undefined
      ? []
      : Object.freeze(
          values
            .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
            .map((value) => value.trim().toLowerCase())
            .slice(0, 64),
        );
  const egressMode = p.egress?.mode === 'allowlist' ? 'allowlist' : 'loopback-only';
  const globalAllowlist = config.egressMode === 'open' ? ['**'] : [...config.egressAllowlist];
  const allowlist =
    egressMode === 'allowlist'
      ? Object.freeze([...new Set([...globalAllowlist, ...clampList(p.egress?.allowlist)])])
      : Object.freeze([...globalAllowlist]);
  return {
    maxConcurrentRuns: clampInt(p.maxConcurrentRuns, config.defaultPerFlowMaxConcurrentRuns, 1, config.perFlowMaxConcurrentRunsCap),
    nodeTimeoutMs: clampInt(p.nodeTimeoutMs, config.defaultNodeTimeoutMs, 1, config.maxNodeTimeoutMs),
    maxRetries: clampInt(p.maxRetries, 0, 0, config.maxRetriesCap),
    backoffBaseMs: clampInt(p.backoffBaseMs, config.backoffBaseMs, 1, config.backoffCapMs),
    backoffCapMs: clampInt(p.backoffCapMs, config.backoffCapMs, 1, 3_600_000),
    runRetentionMs: clampInt(p.runRetentionMs, config.runRetentionMs, 3_600_000, config.runRetentionMs),
    egressMode,
    egressAllowlist: allowlist,
    triggerJitterMs: clampInt(p.triggerJitterMs ?? config.startJitterMs, config.startJitterMs, 0, config.maxJitterMs),
  };
}

/* -------------------------------------------------------------------------- */
/* Egress gate                                                                */
/* -------------------------------------------------------------------------- */

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  '[::1]',
]);

/** Verdict returned for every URL admission check. */
export interface EgressVerdict {
  readonly allowed: boolean;
  readonly reason: string;
  readonly host: string;
  readonly isLoopback: boolean;
  readonly scheme: string;
  readonly port: number | null;
}

interface ParsedUrl {
  readonly scheme: string;
  readonly host: string;
  readonly port: number | null;
  readonly hasUserinfo: boolean;
}

/**
 * Strict URL parser for `scheme://[user:pass@]host[:port]/…`. The WHATWG URL
 * class has whitespace and backslash quirks that are exactly the smuggling
 * routes this gate exists to close, so parsing is done per RFC 3986 instead.
 */
export function parseUrlStrict(rawUrl: string): ParsedUrl | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(trimmed);
  if (schemeMatch === null) return null;
  const scheme = (schemeMatch[1] ?? '').toLowerCase();
  const rest = trimmed.slice(schemeMatch[0].length);
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  if (authority.length === 0) return null;
  let hostPort = authority;
  let hasUserinfo = false;
  const atIndex = hostPort.lastIndexOf('@');
  if (atIndex !== -1) {
    hasUserinfo = true;
    hostPort = hostPort.slice(atIndex + 1);
  }
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close === -1) return null;
    const host = hostPort.slice(0, close + 1);
    const after = hostPort.slice(close + 1);
    let port: number | null = null;
    if (after.startsWith(':')) {
      const parsed = Number.parseInt(after.slice(1), 10);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) return null;
      port = parsed;
    } else if (after.length > 0) {
      return null;
    }
    return { scheme, host: host.toLowerCase(), port, hasUserinfo };
  }
  const colon = hostPort.lastIndexOf(':');
  let host = hostPort;
  let port: number | null = null;
  if (colon !== -1) {
    const parsed = Number.parseInt(hostPort.slice(colon + 1), 10);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) return null;
    host = hostPort.slice(0, colon);
    port = parsed;
  }
  if (host.length === 0) return null;
  return { scheme, host: host.toLowerCase(), port, hasUserinfo };
}

function parseIpv4(host: string): readonly [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number.parseInt(part, 10);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets as [number, number, number, number];
}

/** True for any loopback host, including the 127.0.0.0/8 block. */
export function isLoopbackHost(host: string): boolean {
  const lowered = host.toLowerCase();
  if (LOOPBACK_HOSTS.has(lowered)) return true;
  if (lowered === '[::1]' || lowered === '::1' || lowered === '0.0.0.0') return true;
  const ipv4 = parseIpv4(lowered);
  return ipv4 !== null && ipv4[0] === 127;
}

/** IPv4-in-CIDR check for private-range allowlist entries. */
export function ipv4InCidr(host: string, cidr: string): boolean {
  const [range, bitsRaw] = cidr.split('/');
  if (range === undefined || bitsRaw === undefined) return false;
  const bits = Number.parseInt(bitsRaw, 10);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const hostOctets = parseIpv4(host);
  const rangeOctets = parseIpv4(range);
  if (hostOctets === null || rangeOctets === null) return false;
  let hostInt = 0;
  let rangeInt = 0;
  for (let i = 0; i < 4; i += 1) {
    hostInt = (hostInt << 8) | (hostOctets[i] ?? 0);
    rangeInt = (rangeInt << 8) | (rangeOctets[i] ?? 0);
  }
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((hostInt >>> 0) & mask) === ((rangeInt >>> 0) & mask);
}

/** The loopback-guarded egress gate. */
export class EgressPolicy {
  constructor(
    private readonly config: FlowsEngineConfig,
    private readonly operatorAllowlist: readonly string[] = [],
  ) {}

  /** Decide whether an http-call may reach `rawUrl`. Fail-closed. */
  checkUrl(rawUrl: string, flowPolicy?: { readonly egressMode: string; readonly egressAllowlist: readonly string[] }): EgressVerdict {
    const parsed = parseUrlStrict(rawUrl);
    if (parsed === null) {
      return {
        allowed: false,
        reason: 'url did not parse as scheme://host[:port]/… (or contained control characters)',
        host: '',
        isLoopback: false,
        scheme: '',
        port: null,
      };
    }
    if (parsed.scheme !== 'http' && parsed.scheme !== 'https') {
      return {
        allowed: false,
        reason: `scheme '${parsed.scheme}' is not permitted (http/https only)`,
        host: parsed.host,
        isLoopback: false,
        scheme: parsed.scheme,
        port: parsed.port,
      };
    }
    if (parsed.hasUserinfo) {
      return {
        allowed: false,
        reason: 'userinfo (user:pass@) in URLs is not permitted',
        host: parsed.host,
        isLoopback: false,
        scheme: parsed.scheme,
        port: parsed.port,
      };
    }
    const isLoopback = isLoopbackHost(parsed.host);
    if (isLoopback) {
      return { allowed: true, reason: 'loopback host', host: parsed.host, isLoopback: true, scheme: parsed.scheme, port: parsed.port };
    }
    if (this.config.egressMode === 'loopback-only') {
      return {
        allowed: false,
        reason: 'egress posture is loopback-only — non-loopback targets are denied',
        host: parsed.host,
        isLoopback: false,
        scheme: parsed.scheme,
        port: parsed.port,
      };
    }
    const candidates: readonly string[] =
      this.config.egressMode === 'open'
        ? ['**']
        : [...this.operatorAllowlist, ...(flowPolicy?.egressAllowlist ?? [])];
    for (const entry of candidates) {
      if (entry.includes('/')) {
        if (ipv4InCidr(parsed.host, entry)) {
          return { allowed: true, reason: `host matches CIDR entry ${entry}`, host: parsed.host, isLoopback: false, scheme: parsed.scheme, port: parsed.port };
        }
        continue;
      }
      if (hostMatchesGlob(entry, parsed.host)) {
        return { allowed: true, reason: `host matches allowlist entry ${entry}`, host: parsed.host, isLoopback: false, scheme: parsed.scheme, port: parsed.port };
      }
    }
    return {
      allowed: false,
      reason: `host '${parsed.host}' is not on the egress allowlist (flow mode: ${flowPolicy?.egressMode ?? 'loopback-only'})`,
      host: parsed.host,
      isLoopback: false,
      scheme: parsed.scheme,
      port: parsed.port,
    };
  }

  /** Describe the installed posture for inspection surfaces. */
  describe(): { mode: string; allowlist: readonly string[]; loopbackAlwaysAllowed: true } {
    return {
      mode: this.config.egressMode,
      allowlist: this.config.egressMode === 'open' ? ['**'] : this.config.egressAllowlist,
      loopbackAlwaysAllowed: true,
    };
  }
}

/** Validate a policy draft; returns collect-all issues. */
export function validatePolicyDraft(policy: FlowPolicyDraft | undefined, config: FlowsEngineConfig): readonly FlowValidationIssue[] {
  const issues: FlowValidationIssue[] = [];
  if (policy === undefined) return issues;
  const push = (path: string, message: string): void => {
    issues.push({ path, code: 'flows.bad_params', message, severity: 'error' });
  };
  if (policy.maxConcurrentRuns !== undefined && (!Number.isInteger(policy.maxConcurrentRuns) || policy.maxConcurrentRuns < 1 || policy.maxConcurrentRuns > config.perFlowMaxConcurrentRunsCap)) {
    push('policy.maxConcurrentRuns', `maxConcurrentRuns must be an integer in [1, ${config.perFlowMaxConcurrentRunsCap}].`);
  }
  if (policy.nodeTimeoutMs !== undefined && (policy.nodeTimeoutMs < 1 || policy.nodeTimeoutMs > config.maxNodeTimeoutMs)) {
    push('policy.nodeTimeoutMs', `nodeTimeoutMs must be within [1, ${config.maxNodeTimeoutMs}].`);
  }
  if (policy.maxRetries !== undefined && (policy.maxRetries < 0 || policy.maxRetries > config.maxRetriesCap)) {
    push('policy.maxRetries', `maxRetries must be within [0, ${config.maxRetriesCap}].`);
  }
  if (policy.runRetentionMs !== undefined && (policy.runRetentionMs < 3_600_000 || policy.runRetentionMs > config.runRetentionMs)) {
    push('policy.runRetentionMs', 'runRetentionMs may only shorten the platform default and never drop below 1h.');
  }
  if (policy.egress?.mode !== undefined && !['loopback-only', 'allowlist'].includes(policy.egress.mode)) {
    push('policy.egress.mode', "egress.mode must be 'loopback-only' or 'allowlist'.");
  }
  if (policy.triggerJitterMs !== undefined && (policy.triggerJitterMs < 0 || policy.triggerJitterMs > config.maxJitterMs)) {
    push('policy.triggerJitterMs', `triggerJitterMs must be within [0, ${config.maxJitterMs}].`);
  }
  return issues;
}
