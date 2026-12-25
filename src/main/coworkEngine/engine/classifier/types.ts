/**
 * Classifier module — core contract types.
 *
 * The classifier answers, for any workspace file: WHAT it is (category,
 * language, mime), WHAT it is for (role), whether it is TEXT or BINARY,
 * whether it CONTAINS sensitive material (secrets / PII / crypto material),
 * and how RISKY it is to quote, keep or commit. Every result is a plain
 * JSON-serializable object so classifications flow into tool results, events
 * and prompts unmodified (CONVENTIONS §4 — deterministic serialization).
 *
 * The pipeline is pure: `classifyFile` derives everything from the input
 * snapshot (name + optional head bytes + optional text) with zero
 * environment access; `classifyTree` is the Host-fs-driven batch form.
 */

// ---------------------------------------------------------------------------
// Taxonomies
// ---------------------------------------------------------------------------

/**
 * Coarse file category — the "what is it" axis.
 *
 * - `source`      — programming-language source and scripts.
 * - `config`      — project/tool configuration and dependency manifests.
 * - `document`    — prose and documents (markdown, rst, office, pdf).
 * - `data`        — structured data (json/yaml/csv/xml) incl. binary DBs.
 * - `asset`       — images, audio, video, fonts.
 * - `archive`     — compressed archives and packages.
 * - `binary`      — executables, objects, VM bytecode.
 * - `vcs`         — version-control metadata files (.gitignore & friends).
 * - `build`       — build system inputs and CI scripts.
 * - `test`        — automated test code and specs.
 * - `lockfile`    — dependency lock files (deterministic replay artifacts).
 * - `notebook`    — computational notebooks.
 */
export type FileCategory =
  | "source"
  | "config"
  | "document"
  | "data"
  | "asset"
  | "archive"
  | "binary"
  | "vcs"
  | "build"
  | "test"
  | "lockfile"
  | "notebook";

/**
 * Role of the file inside its project — the "what is it for" axis. A file
 * has exactly one primary role; the classifier picks the most specific one
 * from name, path and content evidence.
 *
 * - `entrypoint`   — index/main/mod/app roots of modules or apps.
 * - `module`       — ordinary imported source unit.
 * - `test`         — automated tests and specs.
 * - `fixture`      — fixed test input data.
 * - `documentation`— human-facing docs.
 * - `asset`        — media and static resources.
 * - `generated`    — build output, minified bundles, protobuf stubs.
 * - `manifest`     — dependency/build manifests and tool descriptors.
 * - `ci`           — CI/CD pipeline definitions.
 * - `secret`       — credential-shaped files (keys, .env).
 * - `data`         — data payloads.
 * - `unknown`      — nothing more specific could be determined.
 */
export type FileRole =
  | "entrypoint"
  | "module"
  | "test"
  | "fixture"
  | "documentation"
  | "asset"
  | "generated"
  | "manifest"
  | "ci"
  | "secret"
  | "data"
  | "unknown";

/** Text-vs-binary verdict for the file's dominant content. */
export type TextBinary = "text" | "binary" | "unknown";

/**
 * Overall sensitivity level of a file — the maximum {@link Severity} of its
 * findings, mapped down for display: `info` folds into `low`, and no
 * findings at all is `clean`.
 */
export type SensitivityLevel = "clean" | "low" | "medium" | "high" | "critical";

/** Severity of one detector's findings. Ordered `info < low < … < critical`. */
export type Severity = "info" | "low" | "medium" | "high" | "critical";

/** Detector family: leaked credentials, personal data, or crypto material. */
export type SensitivityKind = "secret" | "pii" | "crypto";

// ---------------------------------------------------------------------------
// Sensitivity findings
// ---------------------------------------------------------------------------

/**
 * One masked occurrence of sensitive material.
 *
 * `excerpt` is ALWAYS masked (at most first 4 + last 4 characters, middle
 * replaced by `…`) — the classifier never emits full secret material, in
 * line with CONVENTIONS §6 "never log secrets".
 */
export interface SensitivityMatch {
  /** 1-based line of the match (0 for filename-based pseudo matches). */
  line: number;
  /** 1-based column (code-point offset within the line; 0 for pseudo matches). */
  column: number;
  /** Masked excerpt — safe for prompts, events and logs. */
  excerpt: string;
}

/** All matches of one detector within one file. */
export interface SensitivityFinding {
  /** Detector identifier, e.g. `aws-access-key-id`. */
  detectorId: string;
  /** Human label, e.g. `AWS Access Key ID`. */
  label: string;
  /** Detector family. */
  kind: SensitivityKind;
  /** Worst-case severity of this detector's pattern class. */
  severity: Severity;
  /** Number of occurrences found (capped by the scan limits). */
  count: number;
  /** Up to N masked matches, ordered by position. */
  matches: SensitivityMatch[];
}

/** Sensitivity verdict attached to a {@link FileClassification}. */
export interface SensitivityReport {
  /** Aggregate level — max finding severity mapped per {@link SensitivityLevel}. */
  level: SensitivityLevel;
  /** Findings in deterministic registry order. */
  findings: SensitivityFinding[];
  /** Whether the text content was actually scanned. */
  scanned: boolean;
  /** Why content was not scanned, when `scanned` is false. */
  note?: string;
}

// ---------------------------------------------------------------------------
// Classification result & input
// ---------------------------------------------------------------------------

/** Full classification of one file — the classifier's primary output. */
export interface FileClassification {
  /** Final path segment (`server.spec.ts`). */
  name: string;
  /** Path used for inference (`src/server.spec.ts`); equals `name` when absent. */
  path: string;
  /** Coarse category. */
  category: FileCategory;
  /** Primary role. */
  role: FileRole;
  /** Language identifier (`typescript`, `python`) or null when unknown. */
  language: string | null;
  /** Best MIME type. */
  mime: string;
  /** Text/binary/unknown verdict. */
  textBinary: TextBinary;
  /** Sensitivity verdict (filename rules always; content scan when text). */
  sensitivity: SensitivityReport;
  /** Risk score 0 (harmless) – 100 (do not quote/commit). */
  riskScore: number;
  /** Classification confidence 0–1 — agreement across the signal sources. */
  confidence: number;
  /**
   * Human-readable evidence trail in deterministic order (catalog → magic →
   * shebang → content → role → sensitivity → score), e.g.
   * `"extension .ts → source/typescript"`, `"magic: PNG"`.
   */
  signals: string[];
  /** File size in bytes (from the caller's stat; 0 when unknown). */
  byteSize: number;
  /** Line count when text was provided, else null. */
  lineCount: number | null;
}

/**
 * Input snapshot for {@link classifyFile}. Purely descriptive — callers
 * supply what they have; the classifier degrades gracefully.
 */
export interface ClassifyInput {
  /** File name (may include the full path; the basename is extracted). */
  name: string;
  /** Path relative to the scan root, used for role inference. */
  relativePath?: string;
  /** File size in bytes (best known). */
  byteSize: number;
  /** Raw first bytes (>= 16 recommended; up to 4 KB enables ZIP sniffing). */
  headBytes?: Uint8Array;
  /** Decoded text content (first N KB is enough; enables content scans). */
  text?: string;
}

// ---------------------------------------------------------------------------
// Catalog contracts
// ---------------------------------------------------------------------------

/** One entry of the extension / special-name catalog. */
export interface CatalogEntry {
  /** Category assigned to files with this marker. */
  category: FileCategory;
  /** Language identifier when the marker implies one. */
  language?: string;
  /** MIME type. */
  mime: string;
  /** Whether files with this marker are binary. */
  binary: boolean;
  /** Role hint used when nothing more specific applies. */
  roleHint?: FileRole;
}

/** Which catalog stage produced a match, for the evidence trail. */
export type CatalogMatchKind = "special-name" | "compound-suffix" | "extension";

/** Result of the catalog lookup over a file name. */
export interface CatalogMatch {
  /** The matched entry. */
  entry: CatalogEntry;
  /** Which stage matched. */
  kind: CatalogMatchKind;
  /** The normalized marker that matched (`".d.ts"`, `"package.json"`, `".ts"`). */
  matchedOn: string;
}

// ---------------------------------------------------------------------------
// Tree report
// ---------------------------------------------------------------------------

/** Aggregate counts for one bucket (category or language). */
export interface CategoryCount {
  /** Bucket name (`source`, `typescript`, or `"(none)"` for no language). */
  name: string;
  /** Number of files. */
  count: number;
  /** Total bytes of those files. */
  bytes: number;
}

/** Whole-tree totals. */
export interface TreeTotals {
  /** Files classified (never exceeds `maxEntries`). */
  files: number;
  /** Directories visited (ignored directories excluded). */
  directories: number;
  /** Total bytes of classified files. */
  bytes: number;
  /** Files whose verdict was `text`. */
  textFiles: number;
  /** Files whose verdict was `binary`. */
  binaryFiles: number;
}

/** A finding projected onto its file path (tree-level view). */
export interface TreeFinding {
  /** Path relative to the scan root. */
  path: string;
  /** The finding (detector, severity, masked matches). */
  finding: SensitivityFinding;
}

/** Options for {@link classifyTree}. */
export interface ClassifyTreeOptions {
  /** Absolute or workspace-relative root to scan (passed to the Host fs port). */
  root: string;
  /** Maximum files to classify (default 2000). */
  maxEntries?: number;
  /** Maximum directory depth (default 12). */
  maxDepth?: number;
  /** Maximum bytes read per file (default 262144). */
  maxFileBytes?: number;
  /** Include dotfiles/dirs other than the always-ignored set (default true). */
  includeHidden?: boolean;
  /** Cooperative cancellation — checked between files. */
  signal?: AbortSignal;
}

/** The full tree scan report — pure JSON, deterministic ordering. */
export interface TreeReport {
  /** The root that was scanned. */
  root: string;
  /** Aggregate totals. */
  totals: TreeTotals;
  /** Files per category, count-desc then name-asc. */
  byCategory: CategoryCount[];
  /** Files per language (null language → `"(none)"`), count-desc then name-asc. */
  byLanguage: CategoryCount[];
  /** Files per sensitivity level (all five levels, always present). */
  bySensitivity: Record<SensitivityLevel, number>;
  /** All findings, severity-desc then path-asc then detectorId-asc. */
  findings: TreeFinding[];
  /** Per-file classifications, risk-desc then path-asc. */
  files: FileClassification[];
  /** True when `maxEntries` cut the walk short. */
  truncated: boolean;
  /** Ignored directory names encountered (unique, sorted). */
  ignored: string[];
}
