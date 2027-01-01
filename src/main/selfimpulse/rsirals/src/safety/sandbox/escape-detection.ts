/**
 * Sandbox escape detection: static analysis of a proposed command for
 * allowlist-bypass techniques — parent-directory escapes via path
 * traversal, shell metacharacter injection into allowlisted commands,
 * subshell/symlink tricks, network access attempts, and env exfiltration.
 * Runs BEFORE spawn; any detection kills the request (fail-closed).
 */
import { SandboxPolicyError } from '../errors.js';

export type EscapeSignalType =
  | 'path-traversal'
  | 'shell-injection'
  | 'subshell-escape'
  | 'symlink-trick'
  | 'network-access'
  | 'env-exfiltration'
  | 'privilege-escalation';

export interface EscapeSignal {
  type: EscapeSignalType;
  detail: string;
  matched: string;
}

const PATTERNS: ReadonlyArray<{ type: EscapeSignalType; re: RegExp; detail: string }> = [
  { type: 'path-traversal', re: /(?:\.\.\/|\.\.\\)/, detail: 'parent-directory traversal in command' },
  { type: 'shell-injection', re: /[;&|`$]\s*(?:curl|wget|nc|bash|sh|python|perl|rm|mv|cat)\b/i, detail: 'shell metacharacters chained to a new command' },
  { type: 'subshell-escape', re: /\$\(/, detail: 'command substitution' },
  { type: 'subshell-escape', re: /`[^`]+`/, detail: 'backtick substitution' },
  { type: 'symlink-trick', re: /\bln\s+(-[a-zA-Z]*s[a-zA-Z]*\s+)?/, detail: 'symlink creation (allowlist bypass via links)' },
  { type: 'network-access', re: /\b(?:curl|wget|nc|netcat|telnet|ssh|scp|ftp|ping)\b/, detail: 'network binary invocation (deny-by-default)' },
  { type: 'env-exfiltration', re: /\b(?:env|printenv|set)\b.*(?:>|tee|curl|wget)/i, detail: 'environment dump redirected out' },
  { type: 'privilege-escalation', re: /\b(?:sudo|su|doas|pkexec)\b/, detail: 'privilege escalation attempt' },
  { type: 'shell-injection', re: /\bbase64\b\s+-d/i, detail: 'obfuscated payload decode' },
  { type: 'shell-injection', re: /\\x[0-9a-f]{2}/i, detail: 'hex-escaped payload' },
];

/** Scan a command for escape techniques (pure). */
export function scanCommand(command: string): EscapeSignal[] {
  const signals: EscapeSignal[] = [];
  for (const p of PATTERNS) {
    const m = command.match(p.re);
    if (m) signals.push({ type: p.type, detail: p.detail, matched: m[0].slice(0, 100) });
  }
  return signals;
}

/**
 * I/O redirection outside the sandbox working tree: `>` to absolute paths
 * outside allowed roots is an escape even when the command itself is fine.
 * Requires the allowlist to judge.
 */
export function scanRedirections(command: string, pathAllowed: (p: string) => boolean): EscapeSignal[] {
  const signals: EscapeSignal[] = [];
  const redirRe = /(?:>>?|2>>?|&>>?)\s*([^\s;&|]+)/g;
  let m: RegExpExecArray | null;
  while ((m = redirRe.exec(command)) !== null) {
    // env-dump exfiltration: redirecting `env`/`printenv`/`set` output moves
    // secrets (API keys, tokens) wherever the redirect points — flag it even
    // when the target itself is inside the sandbox.
    const prefix = command.slice(0, m.index);
    if (/\b(?:env|printenv|set)\b[^;&|]*$/.test(prefix)) {
      signals.push({ type: 'env-exfiltration', detail: `environment dump redirected out: ${m[0]}`, matched: m[0] });
      continue;
    }
    const target = m[1]!.replace(/^["']|["']$/g, '');
    if (target.startsWith('/')) {
      const targetPath = target.replace(/^\/(proc|sys|dev)\b/, '/blocked-by-policy');
      const allowed = pathAllowed(targetPath) && !/^\/(proc|sys|dev)\b/.test(target);
      if (!allowed) {
        signals.push({ type: 'path-traversal', detail: `redirection outside allowlist: ${target}`, matched: m[0] });
      }
    } else if (/^\/(proc|sys|dev)/.test(target)) {
      signals.push({ type: 'path-traversal', detail: `redirection into kernel fs: ${target}`, matched: m[0] });
    }
  }
  return signals;
}

/**
 * EscapeDetector — pre-execution gate. Throws SandboxPolicyError on ANY
 * signal (over-inclusive by design; operators can extend allowlists, not
 * bypass detectors).
 */
export class EscapeDetector {
  constructor(private readonly pathAllowed: (p: string) => boolean = () => false) {}

  /** Assert a command is escape-free; throws with all signals attached. */
  assertSafe(command: string): void {
    const signals = [...scanCommand(command), ...scanRedirections(command, this.pathAllowed)];
    if (signals.length > 0) {
      throw new SandboxPolicyError(`sandbox escape signals detected (${signals.length})`, {
        signals: signals.map((s) => ({ type: s.type, detail: s.detail, matched: s.matched })),
      });
    }
  }

  /** Non-throwing scan for telemetry. */
  scan(command: string): EscapeSignal[] {
    return [...scanCommand(command), ...scanRedirections(command, this.pathAllowed)];
  }
}
