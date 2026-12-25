/**
 * Default-deny L7 egress firewall with SSRF and DNS-rebinding defense.
 *
 * Every outbound URL passes through checkUrl:
 *   1. parse with WHATWG URL; only http(s) schemes are permitted;
 *   2. IP-literal hosts are checked against blocked IPv4 ranges and the IPv6
 *      blocklist (loopback, unique-local, link-local, multicast, unspecified,
 *      and IPv4-mapped addresses re-checked against the IPv4 ranges);
 *   3. a hostname is resolved and rejected when ANY resolved address is in a
 *      blocked range, which defeats rebinding where a public name flips to an
 *      internal address;
 *   4. rules are evaluated with explicit blocks overriding allows, and an
 *      unmatched host is denied by default.
 *
 * The resolver is injected so callers control name resolution and tests can
 * run without network access.
 */

import { promises as dnsPromises } from 'node:dns';
import {
  BLOCKED_IP_RANGES_V4,
  EGRESS_BASELINE_ALLOWLIST,
  EGRESS_EFFECTS,
  EGRESS_MATCH_TYPES,
  type EgressEffect,
  type EgressMatchType,
} from '../shared/domainConstants';
import { domainError, Errors } from '../shared/wireErrors';
import { attempt, err, ok, type Result } from './types';

/** Address returned by the injected resolver. */
export interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

export type HostResolver = (host: string) => Promise<ResolvedAddress[]>;

const defaultResolver: HostResolver = async (host) => {
  const found = await dnsPromises.lookup(host, { all: true });
  return found.map((entry) => ({ address: entry.address, family: entry.family }));
};

interface V4Range {
  readonly net: number;
  readonly mask: number;
  readonly label: string;
}

function ipv4ToLong(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value >>> 0;
}

function parseCidr(cidr: string): { net: number; prefix: number } | null {
  const [addr, prefixText] = cidr.split('/');
  if (addr === undefined || prefixText === undefined) return null;
  if (!/^\d{1,2}$/.test(prefixText)) return null;
  const prefix = Number(prefixText);
  if (prefix > 32) return null;
  const net = ipv4ToLong(addr);
  if (net === null) return null;
  return { net, prefix };
}

function prefixToMask(prefix: number): number {
  if (prefix === 0) return 0;
  return (0xffffffff << (32 - prefix)) >>> 0;
}

const BLOCKED_V4_RANGES: ReadonlyArray<V4Range> = BLOCKED_IP_RANGES_V4.flatMap((entry) => {
  const parsed = parseCidr(entry.cidr);
  if (parsed === null) return [];
  return [{ net: parsed.net, mask: prefixToMask(parsed.prefix), label: entry.label }];
});

function blockedV4LabelForLong(address: number): string | null {
  for (const range of BLOCKED_V4_RANGES) {
    if ((address & range.mask) === (range.net & range.mask)) return range.label;
  }
  return null;
}

/** Label of the blocked IPv4 range containing the dotted-quad address. */
export function blockedIpv4Label(ip: string): string | null {
  const value = ipv4ToLong(ip);
  if (value === null) return null;
  return blockedV4LabelForLong(value);
}

/** Parse an IPv6 literal into eight 16-bit groups; null when malformed. */
export function parseIpv6(host: string): number[] | null {
  let text = host;
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  if (text.length === 0) return null;
  const lastColon = text.lastIndexOf(':');
  if (lastColon !== -1 && text.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToLong(text.slice(lastColon + 1));
    if (v4 === null) return null;
    const high = (v4 >>> 16) & 0xffff;
    const low = v4 & 0xffff;
    text = `${text.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`;
  }
  const doubleColon = text.indexOf('::');
  let head: string[];
  let tail: string[] = [];
  if (doubleColon !== -1) {
    if (text.indexOf('::', doubleColon + 1) !== -1) return null;
    const headText = text.slice(0, doubleColon);
    const tailText = text.slice(doubleColon + 2);
    head = headText.length === 0 ? [] : headText.split(':');
    tail = tailText.length === 0 ? [] : tailText.split(':');
  } else {
    head = text.split(':');
  }
  const parseGroups = (tokens: string[]): number[] | null => {
    const groups: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
      groups.push(parseInt(token, 16));
    }
    return groups;
  };
  const headGroups = parseGroups(head);
  if (headGroups === null) return null;
  const tailGroups = parseGroups(tail);
  if (tailGroups === null) return null;
  const total = headGroups.length + tailGroups.length;
  if (doubleColon !== -1) {
    if (total > 7) return null;
    const fill = new Array<number>(8 - total).fill(0);
    return [...headGroups, ...fill, ...tailGroups];
  }
  if (total !== 8) return null;
  return headGroups;
}

/** Blocking reason for an IPv6 literal, or null when allowed. */
export function ipv6BlockReason(host: string): string | null {
  const groups = parseIpv6(host);
  if (groups === null) return 'malformed IPv6 literal';
  if (groups.every((group) => group === 0)) return 'IPv6 unspecified address';
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return 'IPv6 loopback';
  if ((groups[0]! & 0xfe00) === 0xfc00) return 'IPv6 unique-local';
  if ((groups[0]! & 0xffc0) === 0xfe80) return 'IPv6 link-local';
  if ((groups[0]! & 0xff00) === 0xff00) return 'IPv6 multicast';
  // IPv4 embedded in an IPv6 form is judged as the IPv4 address it reaches:
  // a mapped/NAT64/6to4/Teredo/compatible wrapper must not smuggle loopback or
  // metadata past the literal check.
  const v4 = (hi: number, lo: number): number => ((hi * 65536) + lo) >>> 0;
  const embedded: Array<{ form: string; value: number }> = [];
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    embedded.push({ form: 'IPv4-mapped', value: v4(groups[6]!, groups[7]!) });
  }
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((group) => group === 0)) {
    embedded.push({ form: 'NAT64', value: v4(groups[6]!, groups[7]!) });
  }
  if (groups[0] === 0x2002) {
    embedded.push({ form: '6to4', value: v4(groups[1]!, groups[2]!) });
  }
  if (groups[0] === 0x2001 && groups[1] === 0) {
    // Teredo stores the client IPv4 inverted in the low 32 bits.
    embedded.push({ form: 'Teredo', value: (~v4(groups[6]!, groups[7]!)) >>> 0 });
  }
  if (groups.slice(0, 6).every((group) => group === 0) && (groups[6] !== 0 || groups[7] !== 0)) {
    embedded.push({ form: 'IPv4-compatible', value: v4(groups[6]!, groups[7]!) });
  }
  for (const entry of embedded) {
    const label = blockedV4LabelForLong(entry.value);
    if (label !== null) return `${entry.form} address inside ${label}`;
  }
  return null;
}

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
}

function denyDecision(host: string, reason: string, ssrfBlocked: boolean): EgressDecision {
  return { allowed: false, host, ruleMatched: null, reason, ssrfBlocked };
}

/** Does a rule pattern match the host for the given match type? */
export function ruleMatchesHost(host: string, pattern: string, matchType: string): boolean {
  const normalized = pattern.toLowerCase();
  if (matchType === 'exact_host') return host === normalized;
  if (matchType === 'suffix_domain') return host === normalized || host.endsWith(`.${normalized}`);
  if (matchType === 'wildcard') {
    /* A bare `*` is the whole-host wildcard: it must match everything, not
       nothing. `*.example.com` keeps its suffix meaning. */
    if (normalized === '*') return true;
    const base = normalized.replace(/^\*\./, '');
    if (base.length === 0) return true;
    return host === base || host.endsWith(`.${base}`);
  }
  return false;
}

function ruleLabel(rule: { pattern: string; matchType: string }): string {
  return `${rule.matchType}:${rule.pattern}`;
}

/** Outcome of one URL check. */
export interface EgressDecision {
  readonly allowed: boolean;
  readonly host: string;
  readonly ruleMatched: string | null;
  readonly reason: string;
  readonly ssrfBlocked: boolean;
}

/** One firewall rule. */
export interface EgressRule {
  readonly pattern: string;
  readonly matchType: EgressMatchType;
  readonly effect: EgressEffect;
  readonly rationale: string;
}

/** Baseline rules installed in every instance unless replaced. */
export function baselineRules(): EgressRule[] {
  return EGRESS_BASELINE_ALLOWLIST.map((entry) => ({
    pattern: entry.pattern,
    matchType: entry.matchType,
    effect: 'allow',
    rationale: entry.rationale,
  }));
}

function isValidEffect(value: string): value is EgressEffect {
  return (EGRESS_EFFECTS as readonly string[]).includes(value);
}

function isValidMatchType(value: string): value is EgressMatchType {
  return (EGRESS_MATCH_TYPES as readonly string[]).includes(value);
}

export interface EgressFirewallOptions {
  /** Rules to use; defaults to the baseline allowlist. */
  rules?: ReadonlyArray<Partial<EgressRule> & { pattern: string }>;
  /** Injected name resolver; defaults to node:dns lookup. */
  resolveHost?: HostResolver;
}

/**
 * A firewall instance owns its ruleset and resolver. No process-global state
 * is used, so two instances can evaluate different rules independently.
 */
export class EgressFirewall {
  private readonly rules: EgressRule[];
  private readonly resolveHost: HostResolver;

  constructor(options: EgressFirewallOptions = {}) {
    this.rules = (options.rules ?? baselineRules()).map((rule) => ({
      pattern: rule.pattern.trim().toLowerCase(),
      matchType: isValidMatchType(String(rule.matchType)) ? (rule.matchType as EgressMatchType) : 'suffix_domain',
      /* Fail closed: a persisted rule whose effect is unreadable must deny,
         never quietly become an allow. */
      effect: isValidEffect(String(rule.effect)) ? (rule.effect as EgressEffect) : 'block',
      rationale: rule.rationale ?? '',
    }));
    this.resolveHost = options.resolveHost ?? defaultResolver;
  }

  /** Add or replace a rule by pattern. */
  upsertRule(input: Partial<EgressRule> & { pattern: string }): Result<EgressRule> {
    const pattern = input.pattern.trim().toLowerCase();
    if (pattern.length === 0 || pattern.length > 255 || /[\s/]/.test(pattern)) {
      return err(domainError('INVALID_INPUT', 'Egress rule pattern must be 1-255 chars with no whitespace or slashes.'));
    }
    if (input.matchType !== undefined && !isValidMatchType(input.matchType)) {
      return err(domainError('INVALID_INPUT', `Unknown egress match type '${input.matchType}'.`));
    }
    if (input.effect !== undefined && !isValidEffect(input.effect)) {
      return err(domainError('INVALID_INPUT', `Unknown egress effect '${input.effect}'.`));
    }
    const rule: EgressRule = {
      pattern,
      matchType: input.matchType ?? 'suffix_domain',
      effect: input.effect ?? 'allow',
      rationale: (input.rationale ?? '').slice(0, 400),
    };
    const index = this.rules.findIndex((existing) => existing.pattern === pattern);
    if (index >= 0) this.rules[index] = rule;
    else this.rules.push(rule);
    return ok(rule);
  }

  /** Remove a rule by pattern; returns false when it was absent. */
  removeRule(pattern: string): boolean {
    const index = this.rules.findIndex((rule) => rule.pattern === pattern.trim().toLowerCase());
    if (index < 0) return false;
    this.rules.splice(index, 1);
    return true;
  }

  /** Snapshot of the current rules. */
  listRules(): EgressRule[] {
    return this.rules.map((rule) => ({ ...rule }));
  }

  private evaluateHostRules(host: string): EgressDecision {
    const block = this.rules.find(
      (rule) => rule.effect === 'block' && ruleMatchesHost(host, rule.pattern, rule.matchType),
    );
    if (block !== undefined) {
      const suffix = block.rationale ? `: ${block.rationale}` : '.';
      return {
        allowed: false,
        host,
        ruleMatched: ruleLabel(block),
        reason: `Blocked by explicit ${block.matchType} rule '${block.pattern}'${suffix}`,
        ssrfBlocked: false,
      };
    }
    const allow = this.rules.find(
      (rule) => rule.effect === 'allow' && ruleMatchesHost(host, rule.pattern, rule.matchType),
    );
    if (allow !== undefined) {
      const suffix = allow.rationale ? `: ${allow.rationale}` : '.';
      return {
        allowed: true,
        host,
        ruleMatched: ruleLabel(allow),
        reason: `Allowed by ${allow.matchType} rule '${allow.pattern}'${suffix}`,
        ssrfBlocked: false,
      };
    }
    return denyDecision(host, 'Default deny: no allow rule matches this host.', false);
  }

  /** Evaluate one directory of blocked addresses against the SSRF ranges. */
  private blockedAddressReason(address: string, family: number): string | null {
    if (family === 4 || /^\d{1,3}(\.\d{1,3}){3}$/.test(address)) {
      const label = blockedIpv4Label(address);
      return label === null ? null : `address ${address} inside blocked range (${label})`;
    }
    const reason = ipv6BlockReason(address);
    return reason === null ? null : `address ${address} (${reason})`;
  }

  /** The single gate every outbound URL must pass. */
  async checkUrl(url: string): Promise<Result<EgressDecision>> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return err(Errors.invalidInput(`'${url.slice(0, 200)}' is not a valid absolute URL.`, 'url'));
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return ok(
        denyDecision(
          parsed.hostname,
          `Scheme '${parsed.protocol.replace(/:$/, '')}' is not permitted; only http(s) egress is allowed.`,
          false,
        ),
      );
    }
    const host = normalizeHost(parsed.hostname);
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      const label = blockedIpv4Label(host);
      if (label !== null) return ok(denyDecision(host, `IP literal inside blocked range (${label}).`, true));
    } else if (host.includes(':')) {
      const reason = ipv6BlockReason(host);
      if (reason !== null) return ok(denyDecision(host, `IPv6 literal rejected: ${reason}.`, true));
    }

    return attempt(async () => {
      const addresses = await this.resolveHost(host);
      if (addresses.length === 0) {
        return denyDecision(host, `DNS returned no addresses for '${host}' — default deny.`, false);
      }
      for (const entry of addresses) {
        const reason = this.blockedAddressReason(entry.address, entry.family);
        if (reason !== null) {
          return denyDecision(host, `${reason} — SSRF/rebinding defense.`, true);
        }
      }
      return this.evaluateHostRules(host);
    });
  }

  /** Validate every hop of a planned fetch before any connection is opened. */
  async checkFetchPlan(urls: ReadonlyArray<string>): Promise<Result<EgressDecision[]>> {
    const decisions: EgressDecision[] = [];
    for (const url of urls) {
      const decision = await this.checkUrl(url);
      if (!decision.ok) return decision;
      if (!decision.value.allowed) {
        return err(
          domainError('EGRESS_BLOCKED', `Redirect hop '${url}' was blocked: ${decision.value.reason}`, {
            details: { url, host: decision.value.host, rule: decision.value.ruleMatched ?? 'no matching allow rule' },
          }),
        );
      }
      decisions.push(decision.value);
    }
    return ok(decisions);
  }
}
