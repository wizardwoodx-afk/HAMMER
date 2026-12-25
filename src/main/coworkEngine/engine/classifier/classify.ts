/**
 * Classifier module — the single-file classification pipeline.
 *
 * `classifyFile` fuses every signal source in a fixed order and records the
 * evidence as it goes, so the returned {@link FileClassification} is both a
 * verdict and its own audit trail:
 *
 * 1. catalog lookup — special names, compound suffixes, extensions;
 * 2. magic bytes — binary formats WIN over the extension on disagreement
 *    (both signals are recorded);
 * 3. shebang — overrides extension-derived language for scripts;
 * 4. text/binary — NUL ratio + control ratio + UTF-8 validity over the head;
 * 5. language — catalog → shebang → content detection, agreement tracked;
 * 6. role — path/name inference (test, fixture, CI, manifest, generated,
 *    entrypoint, secret, documentation);
 * 7. sensitivity — filename rules always, content scan when text;
 * 8. risk score 0–100 and confidence 0–1 from signal agreement.
 *
 * Pure: no environment access, no exceptions for expected inputs.
 */

import { byteStats, controlRatioOfText } from "./bytes";
import { baseName, lookupCatalog, normalizeName } from "./extensions";
import { detectMagicBytes } from "./magicBytes";
import { detectLanguageFromContent } from "./languageDetect";
import type { LanguageGuess } from "./languageDetect";
import { parseShebang } from "./shebang";
import { MAX_TEXT_SCAN_BYTES, scanFilename, scanText, sensitivityLevel } from "./sensitivity";
import { severityRank } from "./sensitivityCore";
import type {
  CatalogMatch,
  ClassifyInput,
  FileCategory,
  FileClassification,
  FileRole,
  SensitivityFinding,
  SensitivityReport,
  TextBinary,
} from "./types";

// ---------------------------------------------------------------------------
// Score tables (deterministic constants)
// ---------------------------------------------------------------------------

/** Base risk by category before sensitivity findings are applied. */
const CATEGORY_BASE_RISK: Readonly<Record<FileCategory, number>> = {
  source: 18,
  config: 12,
  document: 8,
  data: 10,
  asset: 8,
  archive: 18,
  binary: 22,
  vcs: 5,
  build: 10,
  test: 10,
  lockfile: 6,
  notebook: 16,
};

/** Default role when nothing more specific applies. */
const CATEGORY_ROLE_DEFAULT: Readonly<Record<FileCategory, FileRole>> = {
  source: "module",
  config: "manifest",
  document: "documentation",
  data: "data",
  asset: "asset",
  archive: "asset",
  binary: "asset",
  vcs: "unknown",
  build: "manifest",
  test: "test",
  lockfile: "manifest",
  notebook: "data",
};

/** Severity → risk weight for the most severe finding. */
const SEVERITY_RISK_WEIGHT: Readonly<Record<SensitivityFinding["severity"], number>> = {
  info: 4,
  low: 10,
  medium: 20,
  high: 34,
  critical: 55,
};

// ---------------------------------------------------------------------------
// Role inference
// ---------------------------------------------------------------------------

/** Path-segment pattern for CI pipeline locations. */
const CI_PATH_PATTERN = /(^|\/)\.github\/workflows\/|(^|\/)\.gitlab\/ci\/|(^|\/)\.circleci\/|(^|\/)\.drone\.io\//;
/** Path-segment pattern for test locations. */
const TEST_PATH_PATTERN = /(^|\/)(tests?|__tests__|__specs__|spec|__mocks__)(\/|$)/;
/** Path-segment pattern for fixture locations. */
const FIXTURE_PATH_PATTERN = /(^|\/)(fixtures?|__fixtures__|snapshots?|mocks)(\/|$)/;
/** Path-segment pattern for generated-output locations. */
const GENERATED_PATH_PATTERN = /(^|\/)(dist|build|out|coverage|\.next|\.nuxt|\.turbo|generated)(\/|$)/;
/** Basenames (sans extension) treated as module entrypoints. */
const ENTRYPOINT_BASES: ReadonlySet<string> = new Set([
  "index", "main", "mod", "app", "__init__", "cli", "wmain",
]);

/** Inferred role plus the evidence line for the signal trail. */
interface RoleInference {
  role: FileRole;
  evidence: string;
}

/**
 * Infer the primary role from the catalog hint and the path/name shape.
 * Priority: secret > ci > manifest > test > fixture > generated >
 * entrypoint > catalog hint > category default.
 */
function inferRole(
  lowerPath: string,
  lowerBase: string,
  catalog: CatalogMatch | null,
  category: FileCategory,
): RoleInference {
  const hint = catalog?.entry.roleHint;

  if (hint === "secret") return { role: "secret", evidence: "credential-shaped filename" };

  if (hint === "ci" || CI_PATH_PATTERN.test(lowerPath)) {
    return { role: "ci", evidence: CI_PATH_PATTERN.test(lowerPath) ? "CI pipeline location" : "CI filename" };
  }

  if (hint === "manifest") return { role: "manifest", evidence: `${catalog?.matchedOn ?? "name"} is a manifest` };

  if (hint === "test" || TEST_PATH_PATTERN.test(lowerPath) || /(^|\/)(test_|.*_test\.|.*\.spec\.|.*\.test\.)/.test(lowerPath)) {
    if (hint === "test") return { role: "test", evidence: `${catalog?.matchedOn ?? "name"} marks a test` };
    return { role: "test", evidence: "test path or name pattern" };
  }

  if (FIXTURE_PATH_PATTERN.test(lowerPath) || /\.fixture\./.test(lowerBase)) {
    return { role: "fixture", evidence: "fixture path" };
  }

  if (hint === "generated" || GENERATED_PATH_PATTERN.test(lowerPath) || /\.min\./.test(lowerBase) || /\.generated\./.test(lowerBase)) {
    return { role: "generated", evidence: GENERATED_PATH_PATTERN.test(lowerPath) ? "build-output directory" : "generated name pattern" };
  }

  if (hint === "entrypoint") return { role: "entrypoint", evidence: `${catalog?.matchedOn ?? "name"} is a module root` };

  if (category === "source") {
    const sansExt = lowerBase.replace(/\.[^.]+$/, "");
    if (ENTRYPOINT_BASES.has(sansExt)) {
      return { role: "entrypoint", evidence: `${sansExt} is a conventional entrypoint name` };
    }
  }

  if (hint !== undefined) return { role: hint, evidence: `catalog hint from ${catalog?.matchedOn ?? "name"}` };

  const fallback = CATEGORY_ROLE_DEFAULT[category];
  return { role: fallback, evidence: `default for category ${category}` };
}

// ---------------------------------------------------------------------------
// Text/binary decision
// ---------------------------------------------------------------------------

/** Verdict plus the evidence line for the signal trail. */
interface TextBinaryVerdict {
  verdict: TextBinary;
  evidence: string;
}

/**
 * Decide text vs binary. Magic-byte binary wins outright; otherwise the
 * first 8 KB are probed for NUL bytes, control characters and UTF-8
 * validity (bytes path) or the control ratio (text-only path).
 */
function decideTextBinary(
  headBytes: Uint8Array | undefined,
  text: string | undefined,
  catalogBinary: boolean,
  byteSize: number,
): TextBinaryVerdict {
  if (headBytes !== undefined && headBytes.length > 0) {
    const stats = byteStats(headBytes, byteSize);
    const isBinary = stats.nulRatio > 0.005 || stats.controlRatio > 0.1 || stats.invalidUtf8Ratio > 0.05;
    const verdict: TextBinary = isBinary ? "binary" : "text";
    return {
      verdict,
      evidence: `${verdict} (nul ${(stats.nulRatio * 100).toFixed(1)}%, ctrl ${(stats.controlRatio * 100).toFixed(1)}%, invalid-utf8 ${(stats.invalidUtf8Ratio * 100).toFixed(1)}% of first ${stats.examined} bytes)`,
    };
  }
  if (text !== undefined) {
    const ratio = controlRatioOfText(text);
    const verdict: TextBinary = ratio > 0.1 ? "binary" : "text";
    return { verdict, evidence: `${verdict} (control chars ${(ratio * 100).toFixed(1)}% of first 8 KB)` };
  }
  if (catalogBinary) return { verdict: "binary", evidence: "binary per extension catalog (no content probe)" };
  return { verdict: "unknown", evidence: "no content available" };
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/** Compute the 0–100 risk score from category, role and findings. */
function riskScoreOf(category: FileCategory, role: FileRole, findings: readonly SensitivityFinding[]): number {
  let risk = CATEGORY_BASE_RISK[category];
  if (findings.length > 0) {
    let worst = 0;
    for (const finding of findings) {
      worst = Math.max(worst, SEVERITY_RISK_WEIGHT[finding.severity] ?? 10);
    }
    risk += worst;
    // Additional DISTINCT detectors add weight (capped — one file with 6
    // findings is bad, not six times as bad as one).
    risk += 4 * Math.min(findings.length - 1, 4);
  } else if (role === "secret") {
    risk += 18; // secret-shaped file with no finding yet — still suspicious
  }
  return Math.max(0, Math.min(100, Math.round(risk)));
}

/** Confidence from signal agreement (see module doc step 9). */
function confidenceOf(
  catalog: CatalogMatch | null,
  magicAgrees: "yes" | "no" | "absent",
  shebangPresent: boolean,
  contentAgrees: boolean,
  contentTop: LanguageGuess | undefined,
): number {
  let conf = 0.25;
  if (catalog !== null) conf += 0.45;
  if (magicAgrees === "yes") conf += 0.15;
  if (magicAgrees === "no") conf -= 0.1;
  if (shebangPresent) conf += 0.1;
  if (contentAgrees) conf += 0.1;
  if (catalog === null && !shebangPresent && contentTop !== undefined) {
    conf += contentTop.confidence * 0.3;
  }
  return Math.round(Math.max(0.15, Math.min(0.97, conf)) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

/** Count lines the way `split("\n")` sees them (empty text → 0). */
function lineCountOf(text: string): number {
  if (text.length === 0) return 0;
  return text.split("\n").length;
}

/**
 * Classify one file from its name, size, head bytes and/or text.
 *
 * @param input - The descriptive snapshot; `name` is required, everything
 *   else degrades gracefully.
 * @returns The full classification — a plain, JSON-serializable object.
 *
 * @example
 * ```ts
 * classifyFile({ name: "logo.png", byteSize: 8192, headBytes: pngHead });
 * // → { category: "asset", textBinary: "binary", riskScore: 8, … }
 * ```
 */
export function classifyFile(input: ClassifyInput): FileClassification {
  const rawName = input.name.trim();
  const name = baseName(rawName) || "(unnamed)";
  const rawPath = (input.relativePath ?? rawName).trim() || name;
  const path = rawPath.split(/[\\/]+/).filter((s) => s.length > 0).join("/") || name;
  const lowerPath = path.toLowerCase();
  const lowerBase = normalizeName(name);
  const signals: string[] = [];

  // -- Step 1: catalog ------------------------------------------------------
  const catalog = lookupCatalog(name);
  let category: FileCategory = "data";
  let mime = "application/octet-stream";
  let catalogLanguage: string | undefined;
  let catalogBinary = false;
  if (catalog) {
    category = catalog.entry.category;
    mime = catalog.entry.mime;
    catalogLanguage = catalog.entry.language;
    catalogBinary = catalog.entry.binary;
    const langPart = catalog.entry.language ? `/${catalog.entry.language}` : "";
    const kindLabel =
      catalog.kind === "special-name" ? "name" : catalog.kind === "compound-suffix" ? "compound suffix" : "extension";
    signals.push(`${kindLabel} ${catalog.matchedOn} → ${catalog.entry.category}${langPart}`);
  }

  // -- Step 2: magic bytes --------------------------------------------------
  const headBytes = input.headBytes;
  let magicAgrees: "yes" | "no" | "absent" = "absent";
  const magic = headBytes !== undefined && headBytes.length >= 4 ? detectMagicBytes(headBytes) : null;
  if (magic) {
    signals.push(`magic: ${magic.format}${magic.detail ? ` (${magic.detail})` : ""}`);
    if (catalog) {
      magicAgrees = magic.category === category ? "yes" : "no";
      if (magicAgrees === "no") {
        // Binary magic wins over the extension — record both signals.
        signals.push(`magic overrides extension: ${category} → ${magic.category}`);
        category = magic.category;
      }
    } else {
      magicAgrees = "yes"; // only signal present — no disagreement possible
      category = magic.category;
    }
    mime = magic.mime;
    catalogBinary = true;
  }

  // -- Step 4: text/binary (before shebang/language — they need the verdict) --
  const textBinaryVerdict = decideTextBinary(headBytes, input.text, catalogBinary, input.byteSize);
  const textBinary = magic ? "binary" : textBinaryVerdict.verdict;
  signals.push(`content: ${textBinaryVerdict.evidence}`);

  // -- Step 3: shebang ------------------------------------------------------
  const shebang = input.text !== undefined && textBinary !== "binary" ? parseShebang(input.text) : null;
  if (shebang) {
    signals.push(`shebang: ${shebang.interpreter}${shebang.language ? ` → ${shebang.language}` : " (unknown)"}`);
  }

  // -- Step 5: language -----------------------------------------------------
  const contentGuesses: LanguageGuess[] =
    input.text !== undefined && textBinary !== "binary" ? detectLanguageFromContent(input.text) : [];
  const contentTop = contentGuesses[0];

  let language: string | null = null;
  let languageSource = "none";
  if (shebang?.language) {
    language = shebang.language;
    languageSource = "shebang";
    if (catalogLanguage !== undefined && catalogLanguage !== language) {
      signals.push(`shebang overrides extension language: ${catalogLanguage} → ${language}`);
    }
  } else if (catalogLanguage !== undefined) {
    language = catalogLanguage;
    languageSource = "catalog";
  } else if (contentTop !== undefined && contentTop.confidence >= 0.3) {
    language = contentTop.language;
    languageSource = `content (confidence ${contentTop.confidence.toFixed(2)})`;
  }
  const contentAgrees = language !== null && contentGuesses.some((g) => g.language === language);
  signals.push(
    language === null
      ? "language: unknown"
      : contentAgrees
        ? `language: ${language} (${languageSource}, content agrees)`
        : `language: ${language} (${languageSource})`,
  );

  // Extension-less TEXT with a detected language is source code — the only
  // remaining blind spot of the catalog/magic stages (scripts, piped data).
  if (catalog === null && magic === null && language !== null && textBinary === "text") {
    category = "source";
    signals.push(`category: source (detected language ${language} with no catalog match)`);
  }

  // -- Step 6: role ---------------------------------------------------------
  const roleInference = inferRole(lowerPath, lowerBase, catalog, category);
  signals.push(`role: ${roleInference.role} (${roleInference.evidence})`);

  // -- Step 7: sensitivity --------------------------------------------------
  const findings: SensitivityFinding[] = scanFilename(path);
  let scanned = false;
  let scanNote: string | undefined;
  if (textBinary === "binary") {
    scanNote = "binary content — content scan skipped";
  } else if (input.text !== undefined) {
    scanned = true;
    const scanTextContent =
      input.text.length > MAX_TEXT_SCAN_BYTES ? input.text.slice(0, MAX_TEXT_SCAN_BYTES) : input.text;
    if (scanTextContent.length < input.text.length) {
      scanNote = `text truncated to ${MAX_TEXT_SCAN_BYTES} bytes for scanning`;
    }
    findings.push(...scanText(scanTextContent));
  } else {
    scanNote = "no text content — filename rules only";
  }
  for (const finding of findings) {
    signals.push(`sensitivity: ${finding.label} ×${finding.count} (${finding.severity})`);
  }
  const level = sensitivityLevel(findings);
  const sensitivity: SensitivityReport =
    scanNote === undefined
      ? { level, findings, scanned }
      : { level, findings, scanned, note: scanNote };

  // -- Steps 8–9: score & confidence ----------------------------------------
  const riskScore = riskScoreOf(category, roleInference.role, findings);
  const confidence = confidenceOf(catalog, magicAgrees, shebang !== null, contentAgrees, contentTop);
  signals.push(`risk ${riskScore}/100, confidence ${confidence.toFixed(2)}`);

  return {
    name,
    path,
    category,
    role: roleInference.role,
    language,
    mime,
    textBinary,
    sensitivity,
    riskScore,
    confidence,
    signals,
    byteSize: input.byteSize,
    lineCount: input.text !== undefined ? lineCountOf(input.text) : null,
  };
}

/**
 * Quick sensitivity-only check over text — convenience wrapper for callers
 * that do not need the full classification.
 *
 * @param text - The text to scan (truncated at {@link MAX_TEXT_SCAN_BYTES}).
 * @returns Findings sorted severity-desc, then detector id.
 */
export function scanSensitivity(text: string): SensitivityFinding[] {
  const capped = text.length > MAX_TEXT_SCAN_BYTES ? text.slice(0, MAX_TEXT_SCAN_BYTES) : text;
  return [...scanText(capped)].sort(
    (a, b) => severityRank(b.severity) - severityRank(a.severity) || (a.detectorId < b.detectorId ? -1 : 1),
  );
}
