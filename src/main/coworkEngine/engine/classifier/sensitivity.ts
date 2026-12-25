/**
 * Classifier module — sensitivity scanning pipeline.
 *
 * Assembles the detector registry (secrets + crypto + PII), runs the scan
 * pipeline over text (`scanText`), applies FILENAME-based rules that fire
 * even without content (`.env*`, `id_rsa*`, `*.pem`, …) and aggregates
 * findings into a {@link SensitivityLevel}.
 *
 * Scan hygiene (task spec):
 * - text capped at 512 KB before any detector runs;
 * - at most 50 matches per detector (further self-caps inside detectors);
 * - every excerpt masked by construction (`maskedMatchAt`).
 */

import { PII_DETECTORS } from "./sensitivityPii";
import { SECRET_DETECTORS } from "./sensitivitySecrets";
import { buildLineIndex, maxSeverity, severityRank, type Detector, type ScanContext } from "./sensitivityCore";
import type { SensitivityFinding, SensitivityLevel, Severity } from "./types";

/** Maximum text bytes scanned per file; beyond this the tail is skipped. */
export const MAX_TEXT_SCAN_BYTES = 512 * 1024;
/** Default per-detector match cap. */
export const DEFAULT_MAX_MATCHES_PER_DETECTOR = 50;

/** The full registry: secrets first, then PII — order is the report order. */
export const DETECTORS: readonly Detector[] = [...SECRET_DETECTORS, ...PII_DETECTORS];

// ---------------------------------------------------------------------------
// Filename rules
// ---------------------------------------------------------------------------

/** One filename-based rule (fires without content). */
interface FilenameRule {
  id: string;
  /** Human label INCLUDING the rationale — surfaced verbatim in reports. */
  label: string;
  kind: "secret" | "pii" | "crypto";
  severity: Severity;
  /** Matched against the lowercase basename. */
  test: RegExp;
}

/** Filename rules — ordered, first match per rule family wins. */
const FILENAME_RULES: readonly FilenameRule[] = [
  {
    id: "filename-env",
    label: "Environment file — likely contains credentials",
    kind: "secret",
    severity: "medium",
    test: /^\.?env(\.|$)/,
  },
  {
    id: "filename-private-key",
    label: "Private key file — credential material by filename",
    kind: "secret",
    severity: "high",
    test: /(^|\/)(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.|$)|\.(pem|key|p12|pfx|kdbx|jks|keystore)$/,
  },
  {
    id: "filename-secrets",
    label: "Secrets file — filename suggests credential storage",
    kind: "secret",
    severity: "high",
    test: /(^|\/)[^/]*(credentials?|secrets?|\.htpasswd)[^/]*$/i,
  },
  {
    id: "filename-ssh-config",
    label: "SSH client configuration (hosts, key paths, possible tunnels)",
    kind: "secret",
    severity: "low",
    test: /(^|\/)\.ssh\/config$/,
  },
];

/**
 * Apply the filename rules to a basename (case-insensitive).
 *
 * @param name - The file NAME (final path segment; a leading path is fine —
 *   the `.ssh/config` rule needs it).
 * @returns Pseudo-findings with `line: 0` matches — content never scanned.
 */
export function scanFilename(name: string): SensitivityFinding[] {
  const lower = name.toLowerCase();
  const base = lower.split(/[\\/]+/).pop() ?? lower;
  const findings: SensitivityFinding[] = [];
  for (const rule of FILENAME_RULES) {
    if (rule.test.test(base) || rule.test.test(lower)) {
      findings.push({
        detectorId: rule.id,
        label: rule.label,
        kind: rule.kind,
        severity: rule.severity,
        count: 1,
        matches: [{ line: 0, column: 0, excerpt: base }],
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Text scan pipeline
// ---------------------------------------------------------------------------

/** Options for {@link scanText}. */
export interface ScanTextOptions {
  /** Per-detector match cap (default 50). */
  maxMatchesPerDetector?: number;
  /** Detector subset (default: the full registry). */
  detectors?: readonly Detector[];
}

/**
 * Run every detector over `text` and return the findings (registry order,
 * detectors with zero matches omitted).
 *
 * @param text    - The text content (callers truncate to
 *   {@link MAX_TEXT_SCAN_BYTES} before calling; this function truncates
 *   defensively as well).
 * @param options - Scan options.
 * @returns Findings in registry order — deterministic for identical input.
 */
export function scanText(text: string, options: ScanTextOptions = {}): SensitivityFinding[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const maxMatches = options.maxMatchesPerDetector ?? DEFAULT_MAX_MATCHES_PER_DETECTOR;
  const detectors = options.detectors ?? DETECTORS;
  const probe = text.length > MAX_TEXT_SCAN_BYTES ? text.slice(0, MAX_TEXT_SCAN_BYTES) : text;
  const ctx: ScanContext = { text: probe, lineStarts: buildLineIndex(probe), maxMatches };

  const findings: SensitivityFinding[] = [];
  for (const detector of detectors) {
    const matches = detector.scan(probe, ctx);
    if (matches.length > 0) {
      findings.push({
        detectorId: detector.id,
        label: detector.label,
        kind: detector.kind,
        severity: detector.severity,
        count: matches.length,
        matches,
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

/**
 * Aggregate findings into a single {@link SensitivityLevel}: the maximum
 * severity mapped down (`info` folds into `low`; no findings → `clean`).
 *
 * @param findings - Findings to aggregate (any order).
 */
export function sensitivityLevel(findings: readonly SensitivityFinding[]): SensitivityLevel {
  let worst: Severity | null = null;
  for (const finding of findings) {
    worst = worst === null ? finding.severity : maxSeverity(worst, finding.severity);
  }
  if (worst === null) return "clean";
  switch (worst) {
    case "critical":
      return "critical";
    case "high":
      return "high";
    case "medium":
      return "medium";
    case "low":
    case "info":
      return "low";
    default:
      return "clean";
  }
}

/**
 * Sort findings severity-desc, then by detector id — the deterministic
 * display order used by reports.
 */
export function sortFindingsBySeverity(findings: readonly SensitivityFinding[]): SensitivityFinding[] {
  return [...findings].sort(
    (a, b) => severityRank(b.severity) - severityRank(a.severity) || (a.detectorId < b.detectorId ? -1 : 1),
  );
}
