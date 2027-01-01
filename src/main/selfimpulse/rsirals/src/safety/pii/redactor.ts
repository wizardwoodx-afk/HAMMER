/**
 * PII/PHI detection + redaction pipeline. Runs the pattern registry over
 * text, validates matches (false-positive reduction), and redacts with
 * per-pattern strategies (full removal, mask-last-4, deterministic hash,
 * category tags). Also supports a data-minimization helper (strip fields
 * not needed for a purpose) and validator registry extension.
 */
import { createHash } from 'node:crypto';
import { PiiPipelineError } from '../errors.js';
import { DEFAULT_PII_PATTERNS, type PiiPattern, type PiiCategory } from './patterns.js';

/** One detected PII span. */
export interface PiiFinding {
  patternId: string;
  category: PiiCategory;
  phi: boolean;
  text: string;
  start: number;
  end: number;
}

/** Detect all PII spans in text (validated, deduplicated, ordered). */
export function detectPii(text: string, patterns: readonly PiiPattern[] = DEFAULT_PII_PATTERNS): PiiFinding[] {
  const findings: PiiFinding[] = [];
  for (const pattern of patterns) {
    const re = new RegExp(pattern.re.source, pattern.re.flags.includes('g') ? pattern.re.flags : pattern.re.flags + 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const matched = m[0];
      if (matched.length === 0) {
        re.lastIndex++;
        continue;
      }
      if (pattern.validate && !pattern.validate(matched)) continue;
      findings.push({
        patternId: pattern.id,
        category: pattern.category,
        phi: pattern.phi,
        text: matched,
        start: m.index,
        end: m.index + matched.length,
      });
    }
  }
  // Overlap resolution: higher-priority patterns win, longer spans win, and
  // an accepted span vetoes every OVERLAPPING lower-priority span (not only
  // contained ones) — nested matches like a phone number inside an IBAN must
  // not double-redact or corrupt offsets.
  const priority: Record<PiiCategory, number> = { medical: 5, 'government-id': 4, financial: 4, contact: 3, technical: 2, 'free-text-name': 1 };
  const sorted = [...findings].sort(
    (a, b) => priority[b.category] - priority[a.category] || (b.end - b.start) - (a.end - a.start) || a.start - b.start,
  );
  const accepted: PiiFinding[] = [];
  for (const f of sorted) {
    const overlaps = accepted.some((a) => f.start < a.end && a.start < f.end);
    if (!overlaps) accepted.push(f);
  }
  return accepted.sort((a, b) => a.start - b.start);
}

/** Deterministic pseudonymization hash (keyed). */
export function pseudonymize(value: string, key: string): string {
  return createHash('sha256').update(key + ':' + value).digest('hex').slice(0, 16);
}

export interface RedactionResult {
  text: string;
  findings: PiiFinding[];
  /** Number of spans redacted. */
  redacted: number;
  /** Map redacted fragment → placeholder (for audit receipts). */
  replacements: Array<{ original: string; replacement: string; patternId: string }>;
}

export interface RedactorOptions {
  patterns?: readonly PiiPattern[];
  /** Pseudonymization key for hash strategies. */
  hashKey: string;
  /** Categories to include (default: all except free-text-name). */
  categories?: ReadonlySet<PiiCategory>;
  /** Marker format; {category} and {id} are interpolated. */
  markerFormat?: string;
}

/** Categories enabled by default (free-text names are opt-in only). */
const DEFAULT_CATEGORIES: ReadonlySet<PiiCategory> = new Set(['contact', 'government-id', 'financial', 'medical', 'technical']);

/**
 * PiiRedactor — detection + redaction pipeline. The default set EXCLUDES
 * free-text person names (too false-positive prone for automatic redaction);
 * callers opt in via categories.
 */
export class PiiRedactor {
  private readonly patterns: readonly PiiPattern[];
  private readonly markerFormat: string;
  private readonly categories?: ReadonlySet<PiiCategory>;

  constructor(private readonly opts: RedactorOptions) {
    this.patterns = opts.patterns ?? DEFAULT_PII_PATTERNS;
    this.markerFormat = opts.markerFormat ?? '[{category}]';
    this.categories = opts.categories;
  }

  /** Register an extra pattern at runtime (validator registry). */
  withPattern(pattern: PiiPattern): PiiRedactor {
    return new PiiRedactor({ ...this.opts, patterns: [...this.patterns, pattern] });
  }

  /** Detect without redacting. */
  detect(text: string): PiiFinding[] {
    const cats = this.categories ?? DEFAULT_CATEGORIES;
    return detectPii(text, this.patterns.filter((p) => cats.has(p.category)));
  }

  /** Redact PII from text. */
  redact(text: string): RedactionResult {
    const cats = this.categories ?? DEFAULT_CATEGORIES;
    const findings = detectPii(text, this.patterns.filter((p) => cats.has(p.category)));
    const replacements: RedactionResult['replacements'] = [];
    let out = text;
    // Replace from the end so offsets stay valid.
    for (const f of [...findings].reverse()) {
      const replacement = this.replacementFor(f, text);
      replacements.push({ original: f.text, replacement, patternId: f.patternId });
      out = out.slice(0, f.start) + replacement + out.slice(f.end);
    }
    return { text: out, findings, redacted: findings.length, replacements };
  }

  private replacementFor(f: PiiFinding, fullText: string): string {
    const pattern = this.patterns.find((p) => p.id === f.patternId);
    if (!pattern) throw new PiiPipelineError(`finding references unknown pattern '${f.patternId}'`, { patternId: f.patternId });
    switch (pattern.strategy) {
      case 'full':
        return this.marker(f);
      case 'mask-last4': {
        const digits = f.text.replace(/\D/g, '');
        return `****${digits.slice(-4)}`;
      }
      case 'hash':
        return `hash:${pseudonymize(f.text, this.opts.hashKey)}`;
      case 'category-tag': {
        // Names: keep the FIRST initial for readability, tag the category
        // (full initials would leak the surname letter distribution).
        const initial = `${f.text.split(/\s+/)[0]![0]}.`;
        return `${this.marker(f)}:${initial}`;
      }
      default: {
        void fullText;
        return this.marker(f);
      }
    }
  }

  private marker(f: PiiFinding): string {
    return this.markerFormat.replace('{category}', f.category).replace('{id}', f.patternId);
  }
}

/**
 * Data-minimization helper: from a record, keep ONLY the fields allowed for
 * the stated purpose (allowlist, not blocklist — GDPR art. 5(1)(c)).
 */
export function minimizeRecord<T extends Record<string, unknown>>(record: T, purpose: string, allowedByPurpose: Readonly<Record<string, readonly string[]>>): { data: Record<string, unknown>; dropped: string[] } {
  const allowed = allowedByPurpose[purpose];
  if (!allowed) {
    // Unknown purpose ⇒ minimal data: nothing is released.
    return { data: {}, dropped: Object.keys(record) };
  }
  const dropped: string[] = [];
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (allowed.includes(k)) data[k] = v;
    else dropped.push(k);
  }
  return { data, dropped };
}
