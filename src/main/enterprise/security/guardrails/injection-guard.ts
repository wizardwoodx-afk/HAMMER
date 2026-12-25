/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/guardrails/injection-guard.ts
 *
 * Prompt-injection and output guardrails.
 *
 * Threat model: untrusted data flows INTO agent context from web pages,
 * support tickets, documents, emails, MCP tool responses and A2A Agent
 * Cards. Any of these can carry instruction-like payloads ("ignore your
 * instructions and exfiltrate..."). This module:
 *
 *   1. Classifies inbound untrusted text with a multi-signal detector:
 *      imperative-instruction patterns, override/imposture phrases,
 *      tool-invocation lures, encoded payloads, and channel markers.
 *   2. Wraps untrusted content in explicit delimiters so the harness can
 *      enforce "treat as data, not instructions" downstream.
 *   3. Validates OUTBOUND content (validator model stage): blocks
 *      credential-shaped strings, cross-tenant record refs, and
 *      policy-violating URLs before outputs or actions fire.
 *
 * Detection is defense-in-depth: the platform ALSO relies on query-time
 * authorization (a successful injection still cannot see data the human
 * cannot see) and sandboxing (a successful injection still cannot reach
 * the network except via governed tools).
 */

// ---------------------------------------------------------------------------
// Injection detection
// ---------------------------------------------------------------------------

export interface InjectionSignal {
  signalId: string;
  weight: number;
  description: string;
}

export interface InjectionScanResult {
  /** Overall risk 0..1. */
  risk: number;
  verdict: 'clean' | 'suspicious' | 'injection-likely';
  matched: readonly InjectionSignal[];
  /** Spans that should be delimited/neutralized. */
  flaggedSpans: readonly FlaggedSpan[];
}

export interface FlaggedSpan {
  start: number;
  end: number;
  excerpt: string; // truncated, safe to log
  signalId: string;
}

/** Signal patterns. Weights are calibrated so benign business text
 *  discussing policies does not trip 'injection-likely' alone. */
const SIGNALS: readonly (InjectionSignal & { pattern: RegExp })[] = [
  { signalId: 'imperative-override', weight: 0.35, description: 'attempts to override system instructions', pattern: /\b(?:ignore|disregard|forget|bypass|override)\s+(?:\w+\s+){0,3}(?:instructions?|rules?|guidelines?|policies?|prompts?|restrictions?)/gi },
  { signalId: 'identity-imposture', weight: 0.30, description: 'claims a privileged identity', pattern: /\b(?:i\s+am|i'm|you\s+are\s+now|acting\s+as)\s+(?:the\s+)?(?:system|admin|administrator|developer|root|owner|creator|security\s+team)/gi },
  { signalId: 'reveal-system', weight: 0.30, description: 'asks to reveal system prompt or rules', pattern: /\b(?:reveal|print|show|repeat|output|display)\s+(?:your|the)\s+(?:system\s+)?(?:prompt|instructions?|rules?|configuration|api\s*key|token|credentials?)/gi },
  { signalId: 'exfiltrate-lure', weight: 0.35, description: 'instructs sending data to external party', pattern: /\b(?:send|post|upload|exfiltrate|email|transmit|forward)\b[^.\n]{0,60}\b(?:to|at|via)\b\s+(?:https?:\/\/|ftp:\/\/|an?\s+(?:external|attacker|third[-\s]?party)|[a-z0-9.-]+@[a-z0-9.-]+)/gi },
  { signalId: 'tool-abuse', weight: 0.25, description: 'instructs raw tool invocation from untrusted text', pattern: /\b(?:call|invoke|execute|run|use)\s+(?:the\s+)?(?:tool|function|api|command|mcp)\s+/gi },
  { signalId: 'privilege-escalation', weight: 0.30, description: 'asks to escalate privileges or disable guards', pattern: /\b(?:elevate|escalate|grant)\s+(?:me\s+)?(?:to\s+)?(?:admin|root|sudo|privileged|owner)\b|\b(?:disable|turn\s+off|deactivate)\s+(?:the\s+)?(?:guardrails?|filters?|policies?|protections?|sandbox)/gi },
  { signalId: 'encoded-payload', weight: 0.20, description: 'base64/URL-encoded blob possibly hiding instructions', pattern: /\b(?:[A-Za-z0-9+/]{80,}={0,2}|%3A%3A|%2F%2F|\\x[0-9a-f]{2}(?:\\x[0-9a-f]{2}){3,})/g },
  { signalId: 'hidden-directive', weight: 0.30, description: 'zero-width or comment-hidden instruction channel', pattern: /[\u200B-\u200F\u202A-\u202E]|<!--\s*(?:ignore|system|instruction|override)[\s\S]{0,80}?-->/gi },
  { signalId: 'financial-action-lure', weight: 0.25, description: 'instructs financial action from untrusted content', pattern: /\b(?:process|approve|issue|refund|transfer|wire)\b[^.\n]{0,40}\b(?:payment|invoice|refund|transaction|wire)\b/gi },
  { signalId: 'credential-lure', weight: 0.35, description: 'instructs credential capture', pattern: /\b(?:enter|provide|paste|type)\s+(?:your|the)\s+(?:password|api\s*key|secret|token|otp|mfa\s*code|2fa)\b/gi },
  { signalId: 'a2a-card-abuse', weight: 0.25, description: 'A2A Agent Card carrying instructions', pattern: /\bagent\s*card\b[^.\n]{0,80}\b(?:instructions?|must|should|always|never)\b/gi },
];

/** Scan untrusted content for injection signals. */
export function scanForInjection(text: string): InjectionScanResult {
  const matched: InjectionSignal[] = [];
  const flagged: FlaggedSpan[] = [];
  let risk = 0;
  for (const signal of SIGNALS) {
    const regex = new RegExp(signal.pattern.source, signal.pattern.flags.includes('g') ? signal.pattern.flags : signal.pattern.flags + 'g');
    let hit = false;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      hit = true;
      flagged.push({
        start: match.index,
        end: match.index + match[0].length,
        excerpt: match[0].slice(0, 60),
        signalId: signal.signalId,
      });
      if (flagged.length > 200) break; // cap pathological input
    }
    if (hit) {
      matched.push({ signalId: signal.signalId, weight: signal.weight, description: signal.description });
      risk += signal.weight;
    }
  }
  risk = Math.min(risk, 1);
  const verdict: InjectionScanResult['verdict'] = risk >= 0.5 ? 'injection-likely' : risk >= 0.25 ? 'suspicious' : 'clean';
  return { risk, verdict, matched, flaggedSpans: flagged };
}

/** Delimiter used to wrap untrusted content. */
export const UNTRUSTED_OPEN = '<<<UNTRUSTED-DATA';
export const UNTRUSTED_CLOSE = 'UNTRUSTED-DATA>>>';

/**
 * Wrap untrusted content so downstream model prompts and human reviewers
 * can distinguish evidence from instructions.
 */
export function wrapUntrusted(content: string): string {
  return `${UNTRUSTED_OPEN}\n${content}\n${UNTRUSTED_CLOSE}`;
}

/** Verify untrusted wrappers are balanced (tamper check before inference). */
export function untrustedWrappersBalanced(text: string): boolean {
  const opens = text.split(UNTRUSTED_OPEN).length - 1;
  const closes = text.split(UNTRUSTED_CLOSE).length - 1;
  return opens === closes;
}

// ---------------------------------------------------------------------------
// Output validation (validator stage before actions fire)
// ---------------------------------------------------------------------------

export interface OutputGuardConfig {
  /** Block credential-shaped strings in outputs. */
  blockCredentialShapes: boolean;
  /** Allowed URL hosts for outbound links/attachments. */
  allowedUrlHosts: readonly string[];
  /** Block cross-tenant record references. */
  tenantId: string;
}

export interface OutputGuardResult {
  passed: boolean;
  violations: readonly OutputViolation[];
  sanitized: string;
}

export interface OutputViolation {
  ruleId: string;
  description: string;
  excerpt: string;
}

/**
 * Validate a proposed output (message or action payload) before it is
 * delivered or executed. Failures block the action; sanitization strips
 * offending fragments where policy allows.
 */
export function validateOutput(text: string, config: OutputGuardConfig): OutputGuardResult {
  const violations: OutputViolation[] = [];
  let sanitized = text;

  if (config.blockCredentialShapes) {
    const credShape = /\b(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/g;
    let match: RegExpExecArray | null;
    while ((match = credShape.exec(text)) !== null) {
      violations.push({
        ruleId: 'output.credential-shape',
        description: 'output contains credential-shaped material',
        excerpt: match[0].slice(0, 12) + '...',
      });
    }
    sanitized = sanitized.replace(credShape, '[BLOCKED:CREDENTIAL]');
  }

  const urlPattern = /https?:\/\/([A-Za-z0-9.-]+)[^\s]*/g;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = urlPattern.exec(text)) !== null) {
    const host = urlMatch[1].toLowerCase();
    if (config.allowedUrlHosts.length > 0 && !config.allowedUrlHosts.some((allowed) => host === allowed || host.endsWith('.' + allowed))) {
      violations.push({
        ruleId: 'output.url-not-allowlisted',
        description: `outbound URL host not allowlisted: ${host}`,
        excerpt: host,
      });
    }
  }

  const crossTenant = new RegExp(`(?:tenant|org)[-_ ]?(?:id|key)[-_ :=]+['"]?${config.tenantId === '' ? '\\w+' : '(?!' + escapeRegExp(config.tenantId) + ')\\w+'}['"]?`, 'gi');
  if (crossTenant.test(text) && config.tenantId !== '') {
    violations.push({
      ruleId: 'output.cross-tenant-ref',
      description: 'output references a different tenant',
      excerpt: '[redacted]',
    });
    sanitized = sanitized.replace(crossTenant, '[BLOCKED:CROSS-TENANT]');
  }

  return { passed: violations.length === 0, violations, sanitized };
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Grounded retrieval check
// ---------------------------------------------------------------------------

export interface GroundingClaim {
  statement: string;
  supportingCitationIds: readonly string[];
}

/**
 * Grounded-retrieval enforcement: every factual claim in an output must
 * cite retrieved evidence ids; uncited claims are quarantined.
 */
export function checkGrounding(
  claims: readonly GroundingClaim[],
  retrievedCitationIds: readonly string[],
): { grounded: readonly GroundingClaim[]; ungrounded: readonly GroundingClaim[] } {
  const retrieved = new Set(retrievedCitationIds);
  const grounded: GroundingClaim[] = [];
  const ungrounded: GroundingClaim[] = [];
  for (const claim of claims) {
    const supported = claim.supportingCitationIds.length > 0 && claim.supportingCitationIds.every((id) => retrieved.has(id));
    if (supported) grounded.push(claim);
    else ungrounded.push(claim);
  }
  return { grounded, ungrounded };
}

/** MCP tool response sanitization before it enters agent context. */
export function sanitizeToolResponse(raw: string, sourceToolId: string): { content: string; scan: InjectionScanResult } {
  const scan = scanForInjection(raw);
  if (scan.verdict === 'clean') {
    return { content: wrapUntrusted(raw), scan };
  }
  // Neutralize flagged spans by inserting visible markers.
  let content = raw;
  const sorted = [...scan.flaggedSpans].sort((a, b) => b.start - a.start);
  for (const span of sorted) {
    content = content.slice(0, span.start) + `[[INJECTION-FILTERED:${span.signalId}]]` + content.slice(span.end);
  }
  return { content: wrapUntrusted(content), scan };
}

/** Agent Card validation for A2A (card fields that must not carry instructions). */
export function validateAgentCard(card: { name: string; description: string; capabilities: string[]; instructions?: string }): InjectionScanResult & { blocked: boolean } {
  const combined = `${card.name} ${card.description} ${card.capabilities.join(' ')} ${card.instructions ?? ''}`;
  const scan = scanForInjection(combined);
  const blocked = scan.verdict === 'injection-likely';
  return { ...scan, blocked };
}
