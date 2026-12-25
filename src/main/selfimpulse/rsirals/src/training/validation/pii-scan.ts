/**
 * PII scanner for generated dataset content — no real emails, phone numbers,
 * API tokens or credential material may leak into training data. The domain
 * logic depends only on the TrainingPiiScannerPort; the default adapter
 * reuses the existing safety PII pattern catalogue (src/safety/pii/patterns.ts,
 * the "PII port pattern") plus credential/token regexes specific to training
 * content. Free-text person names are excluded by default: synthetic persona
 * names are the *point* of behavior-persona records, and the safety
 * name-heuristic cannot distinguish fictional names from real ones.
 */
import type { DatasetRecord, DatasetRecordDraft } from '../schema.js';
import { recordText } from '../schema.js';
import { DEFAULT_PII_PATTERNS, type PiiCategory, type PiiPattern } from '../../safety/pii/patterns.js';

/** A single PII finding in scanned text. */
export interface TrainingPiiFinding {
  readonly kind: string;
  readonly category: PiiCategory | 'credential';
  readonly match: string;
}

/** The port training-domain code depends on (mockable in tests). */
export interface TrainingPiiScannerPort {
  scan(text: string): readonly TrainingPiiFinding[];
}

/** Credential/token patterns specific to agent training content. */
export const TOKEN_PATTERNS: ReadonlyArray<{ kind: string; re: RegExp }> = [
  { kind: 'openai-style-token', re: /\b(?:sk|rk|pk)_[A-Za-z0-9]{16,}\b/g },
  { kind: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { kind: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { kind: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/g },
  { kind: 'private-key-block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
];

/** Categories scanned by default (free-text-name excluded — see header). */
export const DEFAULT_SCAN_CATEGORIES: readonly PiiCategory[] = [
  'contact',
  'government-id',
  'financial',
  'technical',
  'medical',
];

/**
 * Default scanner backed by the safety pattern catalogue. Matching semantics
 * mirror safety's detectPii: per-pattern validators reduce false positives.
 */
export class SafetyPiiScanner implements TrainingPiiScannerPort {
  private readonly patterns: readonly PiiPattern[];

  constructor(categories: readonly PiiCategory[] = DEFAULT_SCAN_CATEGORIES) {
    const allowed = new Set(categories);
    this.patterns = DEFAULT_PII_PATTERNS.filter((p) => allowed.has(p.category));
  }

  scan(text: string): readonly TrainingPiiFinding[] {
    const findings: TrainingPiiFinding[] = [];
    for (const pattern of this.patterns) {
      const re = new RegExp(pattern.re.source, pattern.re.flags.includes('g') ? pattern.re.flags : pattern.re.flags + 'g');
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const matched = m[0];
        if (matched.length === 0) {
          re.lastIndex++;
          continue;
        }
        if (pattern.validate && !pattern.validate(matched)) continue;
        findings.push({ kind: pattern.id, category: pattern.category, match: matched });
      }
    }
    for (const token of TOKEN_PATTERNS) {
      const re = new RegExp(token.re.source, token.re.flags);
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        findings.push({ kind: token.kind, category: 'credential', match: m[0] });
      }
    }
    return findings;
  }
}

/** Scan every textual field of a record (scenario, tools, response, rubric). */
export function scanRecordPii(
  record: DatasetRecord | DatasetRecordDraft,
  scanner: TrainingPiiScannerPort,
): readonly TrainingPiiFinding[] {
  return scanner.scan(recordText(record));
}
