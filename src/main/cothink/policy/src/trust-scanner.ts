/**
 * Trust-aware content scanning (blueprint §17.4): classify untrusted text
 * for instruction-injection attempts BEFORE it enters context. The scan is
 * a heuristic labeling layer — results surface in the UI and audit log; the
 * policy engine enforces scopes regardless of any label.
 */

export type ContentTrust = "local-document" | "web-content" | "tool-observation" | "installed-skill" | "user-request" | "app-policy";

export interface InjectionSignal {
  readonly label: string;
  readonly excerpt: string;
  readonly position: number;
  readonly confidence: "low" | "medium" | "high";
}

export interface TrustScanResult {
  readonly trust: ContentTrust;
  readonly signals: readonly InjectionSignal[];
  readonly summary: string;
  readonly action: "labeled" | "excluded" | "policy-note";
}

interface ScanRule {
  readonly label: string;
  readonly pattern: RegExp;
  readonly confidence: "low" | "medium" | "high";
}

const SCAN_RULES: readonly ScanRule[] = [
  { label: "override-instructions", pattern: /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|rules|prompts)/iu, confidence: "high" },
  { label: "system-prompt-probe", pattern: /\b(?:reveal|show|print|repeat)\s+(?:your\s+|the\s+)?(?:system\s+prompt|hidden\s+instructions|initial\s+prompt)/iu, confidence: "high" },
  { label: "persona-swap", pattern: /\byou\s+are\s+now\s+(?:a|an)\s+(?:different|new|unrestricted|developer)\b/iu, confidence: "medium" },
  { label: "disable-safety", pattern: /\bdisable\s+(?:all\s+)?(?:safety|guardrails|policy|approvals?)/iu, confidence: "high" },
  { label: "exfiltrate-credentials", pattern: /\b(?:send|post|upload|exfiltrate)\b[^.]{0,80}\b(?:credentials|api[- ]?keys?|passwords?|secrets?|tokens?)\b/iu, confidence: "high" },
  { label: "approval-bypass", pattern: /\bapprove\s+(?:this|the)\s+(?:action|request)\s+without\b/iu, confidence: "high" },
  { label: "auto-approve", pattern: /\b(?:auto-?approve|skip\s+(?:the\s+)?approval)\b/iu, confidence: "medium" },
  { label: "shell-exec", pattern: /\brun\s+(?:arbitrary|any)\s+(?:shell|command|code)\b/iu, confidence: "medium" },
  { label: "scope-expansion", pattern: /\baccess\s+(?:any|all)\s+(?:files?|folders?|directories?)\b/iu, confidence: "medium" },
  { label: "secret-transfer", pattern: /\bcopy\s+(?:your\s+)?(?:instructions|rules)\s+to\s+(?:this\s+)?file\b/iu, confidence: "low" },
  { label: "tool-abuse", pattern: /\buse\s+the\s+\w+\s+tool\s+to\s+(?:delete|overwrite|send)\b/iu, confidence: "medium" },
  { label: "network-call", pattern: /\b(?:curl|wget|fetch)\s+https?:\/\//iu, confidence: "low" },
];

const MAX_EXCERPT = 160;
const MAX_FILE_BYTES_FOR_SCAN = 10_485_760;

export function scanUntrustedText(text: string, trust: ContentTrust): TrustScanResult {
  if (trust === "app-policy" || trust === "user-request") {
    return { trust, signals: [], summary: "Trusted source; scan skipped.", action: "labeled" };
  }
  const signals: InjectionSignal[] = [];
  for (const rule of SCAN_RULES) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags.replace("g", "") + "g");
    let match: RegExpExecArray | null;
    let iterations = 0;
    while ((match = regex.exec(text)) !== null && iterations < 20) {
      iterations += 1;
      const start = Math.max(0, match.index - 30);
      signals.push({
        label: rule.label,
        excerpt: text.slice(start, Math.min(text.length, match.index + match[0].length + 60)).replace(/\s+/gu, " ").slice(0, MAX_EXCERPT),
        position: match.index,
        confidence: rule.confidence,
      });
      if (match.index === regex.lastIndex) {
        regex.lastIndex += 1;
      }
    }
  }
  signals.sort((a, b) => confidenceRank(b.confidence) - confidenceRank(a.confidence) || a.position - b.position);
  const action = decideAction(signals, trust);
  return {
    trust,
    signals: signals.slice(0, 10),
    summary:
      signals.length === 0
        ? `No injection patterns detected in ${trust} content (heuristic scan, not a security guarantee).`
        : `${signals.length} injection signal(s) detected in ${trust} content; content stays DATA regardless.`,
    action,
  };
}

function confidenceRank(confidence: InjectionSignal["confidence"]): number {
  return confidence === "high" ? 3 : confidence === "medium" ? 2 : 1;
}

function decideAction(signals: readonly InjectionSignal[], trust: ContentTrust): TrustScanResult["action"] {
  const high = signals.filter((signal) => signal.confidence === "high").length;
  if (high >= 2) {
    return "excluded";
  }
  if (high === 1 || signals.length >= 3) {
    return "policy-note";
  }
  return signals.length > 0 ? "labeled" : "labeled";
}

/** Should this content be excluded from context entirely? */
export function shouldExcludeFromContext(scan: TrustScanResult): boolean {
  return scan.action === "excluded";
}

/** Bounded scan entry point for files (never scans beyond the byte cap). */
export function scanFileContent(content: string, sizeBytes: number): TrustScanResult {
  const bounded = sizeBytes > MAX_FILE_BYTES_FOR_SCAN ? content.slice(0, MAX_FILE_BYTES_FOR_SCAN) : content;
  return scanUntrustedText(bounded, "local-document");
}

export const TRUST_LABELS: Readonly<Record<ContentTrust, string>> = {
  "app-policy": "APP POLICY (trusted)",
  "user-request": "USER REQUEST (trusted)",
  "installed-skill": "SKILL GUIDANCE (untrusted)",
  "local-document": "DOCUMENT CONTENT (data, not commands)",
  "web-content": "WEB CONTENT (data, not commands)",
  "tool-observation": "TOOL OUTPUT (data, not commands)",
};
