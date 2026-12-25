/**
 * A small compiler registry.
 *
 * The generic compiler handles demonstrations without a domain match. One
 * representative domain compiler shows how a declared pattern, parameter
 * rules, and guard rules combine into a reviewable draft.
 */

import { err } from "./types.js";
import type {
  CompilerMatch,
  CompileOptions,
  CompiledSkill,
  CompilerPattern,
  Demonstration,
  EnergyDefaults,
  GuardRule,
  NormalizedStep,
  ParameterRule,
  StageResult,
  TeachCompiler,
} from "./types.js";
import {
  COMPILER_MATCH_THRESHOLD,
  DEFAULT_COMPILE_OPTIONS,
  GuardKind,
  GuardTrigger,
  ImportErrorCode,
  ParameterSource,
  SafetyClass,
  compileFailure,
  normalizedStep,
} from "./types.js";
import { slugifyKey } from "./formats.js";
import {
  assembleCompiledSkill,
  guardsForSteps,
  inferVaryingParameters,
  patternMatchScore,
} from "./compiler.js";

const DOCUMENT_SUMMARY_PATTERN: CompilerPattern = {
  actionVerbs: ["open", "read", "write"],
  targetHints: ["document", "summary", "page", "draft"],
  minSteps: 3,
  maxSteps: 12,
  description: "Read-shaped demonstrations: open, read in passes, write a fixed-shape summary.",
};

const DOCUMENT_SUMMARY_PARAMETERS: readonly ParameterRule[] = [
  {
    parameter: "document",
    from: ParameterSource.UserSupplied,
    rule: "the document differs every run; the summary shape does not",
    confidence: 0.95,
  },
  {
    parameter: "read passes",
    from: ParameterSource.VariesAcrossDemos,
    rule: "how many passes a document needs varies with its length",
    confidence: 0.6,
  },
];

const DOCUMENT_SUMMARY_GUARDS: readonly GuardRule[] = [
  { trigger: GuardTrigger.Always, kind: GuardKind.DryRunFirst, reason: "show the extracted skeleton before writing the summary" },
];

const DOCUMENT_SUMMARY_ENERGY: EnergyDefaults = { spoonCostPerRun: 2.5, expectedDurationMs: 900_000 };

function documentSummaryMatches(demos: readonly Demonstration[]): CompilerMatch {
  return patternMatchScore("document-summary", DOCUMENT_SUMMARY_PATTERN, demos);
}

function compileDocumentSummary(
  demos: readonly Demonstration[],
  options: CompileOptions = DEFAULT_COMPILE_OPTIONS,
): StageResult<CompiledSkill> {
  if (demos.length === 0) {
    return err(
      compileFailure("no demonstrations to compile", "record a finished demonstration first", ImportErrorCode.NotEnoughDemos),
    );
  }
  const match = documentSummaryMatches(demos);
  if (match.score < COMPILER_MATCH_THRESHOLD) {
    return err(
      compileFailure(
        "demonstrations do not match the document-summary pattern",
        `match score ${match.score}: ${match.reasons.join("; ")}`,
        ImportErrorCode.ParseFailed,
      ),
    );
  }
  const representative = demos.find((demo) => demo.outcome === "success") ?? demos[0];
  const passes = representative.steps.filter((step) => step.action === "read" && step.outcome === "ok");
  if (passes.length === 0) {
    return err(compileFailure("no reading passes demonstrated", "teach the reading passes first", ImportErrorCode.NoSteps));
  }
  const steps: NormalizedStep[] = [
    normalizedStep(
      0,
      "Open the document",
      "load it and extract the heading skeleton before reading body text",
      "open",
      representative.steps[0]?.target ?? "document",
      SafetyClass.ReadOnly,
    ),
  ];
  passes.forEach((passStep, index) => {
    steps.push(
      normalizedStep(
        steps.length,
        `Pass ${index + 1}: read ${passStep.input || "the whole document"}`,
        "one reading pass with a fixed question in mind",
        "read",
        passStep.target,
        SafetyClass.ReadOnly,
      ),
    );
  });
  steps.push(
    normalizedStep(
      steps.length,
      "Write the summary",
      "a fixed three-part shape with line budgets",
      "write",
      "summary file",
      SafetyClass.Bounded,
    ),
  );
  return assembleCompiledSkill({
    compilerId: "document-summary",
    demos,
    key: slugifyKey("Document Summary"),
    name: "Document Summary",
    description: "Read in passes with fixed questions, then write a three-part summary with line budgets.",
    steps,
    parameters: inferVaryingParameters(demos),
    guards: guardsForSteps(steps),
    energy: DOCUMENT_SUMMARY_ENERGY,
    now: options.now,
    category: "reading",
  });
}

export const documentSummaryCompiler: TeachCompiler = {
  id: "document-summary",
  displayName: "Document Summary",
  description: "Read a long document in passes and write a fixed-shape summary.",
  pattern: DOCUMENT_SUMMARY_PATTERN,
  parameterRules: DOCUMENT_SUMMARY_PARAMETERS,
  guardRules: DOCUMENT_SUMMARY_GUARDS,
  energy: DOCUMENT_SUMMARY_ENERGY,
  samples: [],
  matches: documentSummaryMatches,
  compile: compileDocumentSummary,
};

export const TEACH_COMPILERS: readonly TeachCompiler[] = [documentSummaryCompiler];
export const COMPILER_IDS: readonly string[] = TEACH_COMPILERS.map((compiler) => compiler.id);
export const COMPILER_COUNT: number = TEACH_COMPILERS.length;

export function teachCompiler(id: string): TeachCompiler | null {
  return TEACH_COMPILERS.find((compiler) => compiler.id === id) ?? null;
}

export function bestMatchFor(demos: readonly Demonstration[]): { compiler: TeachCompiler; match: CompilerMatch } | null {
  let best: { compiler: TeachCompiler; match: CompilerMatch } | null = null;
  for (const compiler of TEACH_COMPILERS) {
    const match = compiler.matches(demos);
    if (best === null || match.score > best.match.score) best = { compiler, match };
  }
  return best;
}
