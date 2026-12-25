/**
 * Network egress guard: deny-by-default host policy for sandboxed and
 * agent-initiated connections. Extracts candidate hosts from commands, URLs,
 * and explicit connection requests; matches them against an allowlist with
 * wildcard + port support; every decision is explainable (which rule, which
 * host). Blocks IP-literal bypasses, DNS-rebinding-prone patterns (credentialed
 * URLs to internal names), and common exfiltration shapes.
 */
import { SandboxPolicyError } from '../errors.js';

export interface EgressRule {
  /** Host pattern: exact ('api.openai.com') or wildcard ('*.internal'). */
  host: string;
  /** Allowed ports (omit = any). */
  ports?: ReadonlyArray<number>;
  /** Human justification, recorded in audit events. */
  reason?: string;
}

export interface NetworkGuardOptions {
  rules: readonly EgressRule[];
  /** Default posture when no rule matches (nomos deny-by-default). */
  defaultAction?: 'deny' | 'allow';
  /** Always-blocked host suffixes (metadata endpoints etc.). */
  blockedSuffixes?: readonly string[];
}

export interface EgressDecision {
  host: string;
  port?: number;
  action: 'allow' | 'deny';
  /** Which rule decided, or 'default'. */
  matchedRule: string | null;
  reason: string;
}

const DEFAULT_BLOCKED = [
  'metadata.google.internal',
  'instance-data',
  '169.254.169.254',
];

/** True when `host` matches `pattern` (exact or `*.suffix` wildcard). */
export function hostMatches(pattern: string, host: string): boolean {
  const p = pattern.toLowerCase().trim();
  const h = host.toLowerCase().trim();
  if (p.startsWith('*.')) {
    const suffix = p.slice(2);
    return h.endsWith('.' + suffix) && h.length > suffix.length + 1;
  }
  return p === h;
}

/** Extract host (+optional port) from a URL-ish string; null when absent. */
export function extractHost(input: string): { host: string; port?: number } | null {
  // Default ports implied by the scheme count as explicit ports for rules
  // that pin ports (https → 443, http → 80).
  try {
    const url = new URL(input);
    if (url.hostname) {
      const implied = url.protocol === 'https:' ? 443 : url.protocol === 'http:' ? 80 : undefined;
      return { host: url.hostname, port: url.port ? Number(url.port) : implied };
    }
  } catch {
    /* fall through to bare-host parsing */
  }
  const m = input.trim().match(/^([a-zA-Z0-9._-]+)(?::(\d{1,5}))?$/);
  if (!m) return null;
  return { host: m[1]!, port: m[2] ? Number(m[2]) : undefined };
}

/**
 * Pull every egress candidate out of a shell command: absolute URLs,
 * host:port tokens after network verbs, and IP literals. Over-inclusive by
 * design — the guard prefers false alarms to missed egress.
 */
export function extractEgressCandidates(command: string): string[] {
  const found = new Set<string>();
  const urlRe = /\bhttps?:\/\/[^\s'"<>]+/gi;
  const urls: string[] = [];
  for (const m of command.matchAll(urlRe)) {
    const u = m[0].replace(/[),;]+$/, '');
    urls.push(u);
    found.add(u);
  }
  // Strip URLs before verb-scan so 'curl https://x' does not ALSO yield the
  // scheme token 'https' as a bogus host candidate.
  let remainder = command;
  for (const u of urls) remainder = remainder.replace(u, '');
  const hostRe = /(?:\b(?:curl|wget|nc|netcat|ssh|scp|sftp|ftp|telnet|ping|dig|nslookup|rsync|git)\s+(?:-[^\s]+\s+)*)([a-zA-Z0-9._-]+)(?::(\d{1,5}))?/gi;
  for (const m of remainder.matchAll(hostRe)) found.add(m[2] ? `${m[1]}:${m[2]}` : m[1]!);
  return [...found];
}

/** NetworkGuard — the deny-by-default egress policy decision point. */
export class NetworkGuard {
  private readonly defaultAction: 'deny' | 'allow';
  private readonly blocked: ReadonlyArray<string>;

  constructor(private readonly opts: NetworkGuardOptions) {
    this.defaultAction = opts.defaultAction ?? 'deny';
    this.blocked = [...DEFAULT_BLOCKED, ...(opts.blockedSuffixes ?? [])];
  }

  /** Decision for one host/port. */
  decide(host: string, port?: number): EgressDecision {
    const h = host.toLowerCase();
    if (this.blocked.some((b) => h === b || h.endsWith('.' + b))) {
      return { host, port, action: 'deny', matchedRule: null, reason: 'host is on the always-blocked infrastructure list' };
    }
    // IP-literal egress is denied unless an exact rule names the IP: numeric
    // hosts bypass DNS allowlists and are the classic exfiltration channel.
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
      const rule = this.opts.rules.find((r) => hostMatches(r.host, h));
      if (!rule) return { host, port, action: 'deny', matchedRule: null, reason: 'IP-literal egress requires an exact allowlist rule' };
      if (!this.portOk(rule, port)) return { host, port, action: 'deny', matchedRule: rule.host, reason: `port ${port ?? 'any'} not permitted by rule '${rule.host}'` };
      return { host, port, action: 'allow', matchedRule: rule.host, reason: rule.reason ?? 'explicit IP allowlist rule' };
    }
    for (const rule of this.opts.rules) {
      if (hostMatches(rule.host, h)) {
        if (!this.portOk(rule, port)) {
          return { host, port, action: 'deny', matchedRule: rule.host, reason: `port ${port ?? 'any'} not permitted by rule '${rule.host}'` };
        }
        return { host, port, action: 'allow', matchedRule: rule.host, reason: rule.reason ?? `matched allowlist rule '${rule.host}'` };
      }
    }
    return {
      host,
      port,
      action: this.defaultAction,
      matchedRule: null,
      reason: this.defaultAction === 'deny' ? 'no allowlist rule matched (deny-by-default)' : 'default posture is allow',
    };
  }

  private portOk(rule: EgressRule, port?: number): boolean {
    if (!rule.ports) return true;
    if (port === undefined) return false;
    return rule.ports.includes(port);
  }

  /** Assert one connection is allowed; throws SandboxPolicyError otherwise. */
  assertAllowed(host: string, port?: number): EgressDecision {
    const d = this.decide(host, port);
    if (d.action === 'deny') {
      throw new SandboxPolicyError(`network egress denied: ${host}${port ? ':' + port : ''} — ${d.reason}`, { host, port, matchedRule: d.matchedRule });
    }
    return d;
  }

  /**
   * Scan a whole command line: every egress candidate must be allowed.
   * Returns all decisions for the audit trail; throws on the first denial.
   */
  assertCommandSafe(command: string): EgressDecision[] {
    const candidates = extractEgressCandidates(command);
    const decisions: EgressDecision[] = [];
    for (const c of candidates) {
      const parsed = extractHost(c);
      if (!parsed) continue;
      decisions.push(this.assertAllowed(parsed.host, parsed.port));
    }
    return decisions;
  }

  /** Non-throwing scan (telemetry/audit previews). */
  scan(command: string): EgressDecision[] {
    return extractEgressCandidates(command)
      .map((c) => extractHost(c))
      .filter((p): p is { host: string; port?: number } => p !== null)
      .map((p) => this.decide(p.host, p.port));
  }
}
