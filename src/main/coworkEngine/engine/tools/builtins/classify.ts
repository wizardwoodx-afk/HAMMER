/**
 * Classifier builtins — `classify.file` and `classify.tree`.
 *
 * Read-only projections of the pure classifier module onto the
 * workspace:
 *
 * - `classify.file` classifies ONE file (category, role, language, mime,
 *   text/binary, sensitivity with MASKED evidence, risk score) — the model's
 *   pre-flight check before reading unknown files, and its secret/PII audit
 *   probe. Excerpts are masked by construction; no secret material ever
 *   enters an observation (Spec §3.3, CONVENTIONS §6).
 * - `classify.tree` classifies the whole (bounded) workspace subtree and
 *   returns a CONDENSED report — totals, category/language/sensitivity
 *   histograms, findings sorted critical-first, and the highest-risk files.
 *
 * Both tools follow the family pattern of `explore.ts`: paths are confined
 * via `resolveWithin`, args are zod-validated, operational failures are
 * `ok: false` results, and durations ride the injectable monotonic clock.
 */

import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "../../shared/tool";
import { resolveWithin } from "../pathGuard";
import { BUILTIN_TOOL_VERSION, defineTool, toolError, toolOk } from "../types";
import type { ToolDeps } from "../types";
// WHY barrel import: cross-module access goes through the classifier's
// public index (CONVENTIONS §2) — never its internals.
import { classifyFile, classifyTree } from "../../classifier";
import { utf8Encode } from "../../classifier";
import { matchDeepSignatures, runTextProbes } from "../../classifier/extra";
import type {
  CategoryCount,
  FileClassification,
  SensitivityLevel,
  TreeFinding,
  TreeTotals,
} from "../../classifier";

// ---------------------------------------------------------------------------
// Shared constants
// ---------------------------------------------------------------------------

/** Head-bytes window re-derived from the host's decoded text (magic probing). */
const HEAD_DERIVE_LIMIT = 4096;
/** Per-file read cap (mirrors the classifier's tree default). */
const MAX_FILE_BYTES = 262144;
/** Files listed in the `classify.tree` result (report stays context-sized). */
const TREE_RESULT_FILE_CAP = 200;
/** Findings listed in the `classify.tree` result. */
const TREE_RESULT_FINDING_CAP = 100;

// ---------------------------------------------------------------------------
// classify.file
// ---------------------------------------------------------------------------

const ClassifyFileArgsSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(512)
    .describe(
      "Workspace-relative file path to classify, e.g. \"src/config.ts\" or \".env\". " +
        "Absolute paths outside the workspace are rejected.",
    ),
});
type ClassifyFileArgs = z.infer<typeof ClassifyFileArgsSchema>;

/** Compact signals from the deep binary/text analyzers (no raw content). */
export interface DeepSignals {
  signatures: Array<{ id: string; label: string; offset: number }>;
  textProbes: Array<{ probeId: string; label: string; mime: string | null; confidence: number }>;
}

/** Result of `classify.file` — the classification plus its path. */
export interface ClassifyFileResult {
  path: string;
  classification: FileClassification;
  deep: DeepSignals;
}

/**
 * Build `classify.file` — single-file classification with sensitivity audit.
 */
export function createClassifyFileTool(deps: ToolDeps): ToolDefinition<ClassifyFileArgs, ClassifyFileResult> {
  return defineTool({
    name: "classify.file",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Classifies one workspace file WITHOUT reading it into context: category (source/config/",
      "data/…), role (test/manifest/generated/secret/…), language, mime, text-vs-binary, a",
      "sensitivity verdict (leaked credentials, private keys, PII like credit cards/emails,",
      "crypto material) and a 0-100 risk score — each backed by a masked evidence trail.",
      "Use it BEFORE fs.read on unknown files (a binary or secret-laden file should not enter",
      "your context), when auditing for secrets/PII, or to pick the right reader for a file.",
      "Match excerpts are always masked (first/last 4 chars) — this tool never returns usable",
      "secret material. For a whole-workspace overview use classify.tree. Example:",
      'classify.file({"path": "config/production.env"})',
    ].join(" "),
    resultDoc:
      "{path, classification, deep} — classification: {category, role, language, mime, textBinary, sensitivity: {level, findings: [{detectorId, label, severity, count, matches: [{line, column, excerpt-masked}]}]}, riskScore 0-100, confidence, signals, byteSize, lineCount}; deep: {signatures: [{id,label,offset}], textProbes: [{probeId,label,mime,confidence}]} (capped)",
    riskLevel: "low",
    readOnly: true,
    schema: ClassifyFileArgsSchema,
    execute: async (args: ClassifyFileArgs, ctx: ToolContext): Promise<ToolResult<ClassifyFileResult>> => {
      const started = deps.monotonic?.();
      const guard = resolveWithin(ctx.workspaceRoot, args.path);
      if (!guard.ok) return toolError("path_escape", guard.message, { path: args.path });

      const stat = await deps.fs.stat(guard.abs);
      if (stat === null) {
        return toolError("not_found", `File not found: "${args.path}"`, { path: args.path });
      }
      if (stat.kind !== "file") {
        return toolError("not_a_file", `"${args.path}" is a ${stat.kind}, not a file`, { path: args.path });
      }

      // Read a bounded head; the classifier derives both the byte view and
      // the text scan from it.
      const read = await deps.fs.readFile(guard.abs, { maxBytes: MAX_FILE_BYTES });
      if (!read.ok) {
        return toolError("read_failed", `Could not read "${args.path}": ${read.message}`, { path: args.path });
      }

      const headBytes = utf8Encode(read.content, HEAD_DERIVE_LIMIT);
      const classification = classifyFile({
        name: args.path,
        relativePath: args.path,
        byteSize: stat.bytes,
        headBytes,
        text: read.content,
      });

      // Deep signatures and text probes are pure, bounded projections of the
      // same head window — they add sub-format detail without new I/O.
      const deep: DeepSignals = {
        signatures: matchDeepSignatures(headBytes, 8).map((hit) => ({
          id: hit.signatureId,
          label: hit.label,
          offset: hit.offset,
        })),
        textProbes: runTextProbes(read.content.slice(0, HEAD_DERIVE_LIMIT), read.content)
          .slice(0, 8)
          .map((hit) => ({
            probeId: hit.probeId,
            label: hit.label,
            mime: hit.mime,
            confidence: hit.confidence,
          })),
      };

      return toolOk(
        { path: args.path, classification, deep },
        {
          ...(deps.monotonic !== undefined && started !== undefined
            ? { durationMs: Math.max(0, deps.monotonic() - started) }
            : {}),
          bytesRead: read.bytes,
          riskScore: classification.riskScore,
          sensitivity: classification.sensitivity.level,
        },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// classify.tree
// ---------------------------------------------------------------------------

const ClassifyTreeArgsSchema = z.object({
  path: z
    .string()
    .max(512)
    .default("")
    .describe("Workspace-relative directory to scan (default \"\" — the workspace root)."),
  maxEntries: z
    .number()
    .int()
    .min(10)
    .max(2000)
    .default(1000)
    .describe("Maximum files to classify (10-2000, default 1000); truncated=true when cut short."),
});
type ClassifyTreeArgs = z.infer<typeof ClassifyTreeArgsSchema>;

/** Condensed tree report — counts are complete; lists are capped. */
export interface ClassifyTreeResult {
  root: string;
  totals: TreeTotals;
  byCategory: CategoryCount[];
  byLanguage: CategoryCount[];
  bySensitivity: Record<SensitivityLevel, number>;
  findings: TreeFinding[];
  files: FileClassification[];
  truncated: boolean;
  ignored: string[];
}

/**
 * Build `classify.tree` — whole-tree classification report (condensed).
 */
export function createClassifyTreeTool(deps: ToolDeps): ToolDefinition<ClassifyTreeArgs, ClassifyTreeResult> {
  return defineTool({
    name: "classify.tree",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Scans the workspace tree (bounded, read-only) and returns a condensed classification",
      "report: totals, files per category/language, a sensitivity histogram, findings sorted",
      "critical-first (masked excerpts), and the highest-risk files. Use it when summarizing a",
      "repository layout, AUDITING for secrets/PII before committing or sharing a workspace,",
      "or deciding which files are safe to read or quote. node_modules/.git/dist/build and",
      "similar noise directories are skipped by design; per-file reads are capped. For a",
      "single deep-dive use classify.file. Example:",
      'classify.tree({"path": "src", "maxEntries": 500})',
    ].join(" "),
    resultDoc:
      "{root, totals, byCategory, byLanguage, bySensitivity, findings: [{path, finding}] (critical-first, capped), files: [{path, category, role, riskScore, …}] (risk-desc, capped at 200), truncated, ignored} — full counts are always complete; only the lists are capped",
    riskLevel: "low",
    readOnly: true,
    schema: ClassifyTreeArgsSchema,
    execute: async (args: ClassifyTreeArgs, ctx: ToolContext): Promise<ToolResult<ClassifyTreeResult>> => {
      const started = deps.monotonic?.();
      const guard = resolveWithin(ctx.workspaceRoot, args.path === "" ? "." : args.path);
      if (!guard.ok) return toolError("path_escape", guard.message, { path: args.path });

      const stat = await deps.fs.stat(guard.abs);
      if (stat === null) {
        return toolError("not_found", `Directory not found: "${args.path}"`, { path: args.path });
      }
      if (stat.kind !== "dir") {
        return toolError("not_a_directory", `"${args.path}" is a ${stat.kind}, not a directory`, { path: args.path });
      }

      let report;
      try {
        report = await classifyTree(deps.fs, {
          root: guard.abs,
          maxEntries: args.maxEntries,
          signal: ctx.signal,
        });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return toolError("aborted", "Tree scan aborted before completion");
        }
        return toolError("scan_failed", `Tree scan failed: ${error instanceof Error ? error.message : String(error)}`);
      }

      const filesCapped = report.files.slice(0, TREE_RESULT_FILE_CAP);
      const findingsCapped = report.findings.slice(0, TREE_RESULT_FINDING_CAP);
      const truncated =
        report.truncated || report.files.length > filesCapped.length || report.findings.length > findingsCapped.length;

      return toolOk(
        {
          root: args.path === "" ? "." : args.path,
          totals: report.totals,
          byCategory: report.byCategory,
          byLanguage: report.byLanguage,
          bySensitivity: report.bySensitivity,
          findings: findingsCapped,
          files: filesCapped,
          truncated,
          ignored: report.ignored,
        },
        {
          ...(deps.monotonic !== undefined && started !== undefined
            ? { durationMs: Math.max(0, deps.monotonic() - started) }
            : {}),
          filesClassified: report.totals.files,
          findingCount: report.findings.length,
          truncated,
        },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// Family factory
// ---------------------------------------------------------------------------

/** Create the complete `classify.*` family in deterministic order. */
export function createClassifyTools(deps: ToolDeps): ToolDefinition<unknown, unknown>[] {
  return [createClassifyFileTool(deps), createClassifyTreeTool(deps)];
}
