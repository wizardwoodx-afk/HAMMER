/**
 * Demonstration-to-skill compiler.
 *
 * Recorded demonstrations become a parameterized draft: step folding merges
 * repeated patterns into loops, parameter extraction decides which parts
 * vary, guard insertion places ask-before-irreversible gates, and weak
 * inferences are flagged for a person to confirm before install.
 */

import { err, ok } from "./types.js";
import type { Spoons } from "./types.js";
import {
  ConfirmationKind,
  DEFAULT_COMPILE_OPTIONS,
  FieldType,
  GuardKind,
  ImportErrorCode,
  ParameterSource,
  SafetyClass,
  TEACH_DEMO_FORMAT_ID,
  clamp01,
  compileFailure,
  guard,
  normalizedStep,
} from "./types.js";
import type {
  CompileOptions,
  CompiledSkill,
  CompilerMatch,
  CompilerPattern,
  ConfirmationFlag,
  Demonstration,
  DemoStep,
  EnergyDefaults,
  FailureBranch,
  FoldedLoop,
  GuardDirective,
  GuardRule,
  GuardTriggerValue,
  InferredParameter,
  InferredPrecondition,
  NormalizedSkill,
  NormalizedStep,
  SafetyClassValue,
  StageResult,
} from "./types.js";
import { classifyStepSafety } from "./vetting.js";
import { slugifyKey } from "./formats.js";

export function abstractTarget(target: string): string {
  return target
    .replace(/\b[0-9a-f]{8,}\b/gi, "{id}")
    .replace(/\d+/g, "{n}")
    .trim();
}

export function demoSkeleton(demo: Demonstration): readonly string[] {
  return demo.steps.map((step) => `${step.action.toLowerCase()} ${abstractTarget(step.target)}`);
}

export function skeletonSimilarity(a: readonly string[], b: readonly string[]): number {
  const len = Math.max(a.length, b.length);
  if (len === 0) return 1;
  let same = 0;
  for (let i = 0; i < len; i++) {
    if (a[i] === b[i]) same++;
  }
  return same / len;
}

export function consistencyAcross(demos: readonly Demonstration[]): number {
  if (demos.length < 2) return 1;
  let total = 0;
  let pairs = 0;
  for (let i = 0; i < demos.length; i++) {
    for (let j = i + 1; j < demos.length; j++) {
      total += skeletonSimilarity(demoSkeleton(demos[i]), demoSkeleton(demos[j]));
      pairs++;
    }
  }
  return pairs === 0 ? 1 : total / pairs;
}

export function confidenceFromSupport(demoCount: number, consistency: number): number {
  const support = Math.min(demoCount, 4);
  return Math.round(clamp01(0.45 + 0.12 * support + 0.25 * consistency) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Step folding
// ---------------------------------------------------------------------------

export interface FoldResult {
  readonly loops: readonly FoldedLoop[];
  readonly skeleton: readonly DemoStep[];
}

/** Fold runs of at least three consecutive steps with the same shape. */
export function foldDemoSteps(steps: readonly DemoStep[]): FoldResult {
  const loops: FoldedLoop[] = [];
  const skeleton: DemoStep[] = [];
  let runStart = -1;
  let runKey = "";

  const flush = (endExclusive: number): void => {
    if (runStart < 0) return;
    const length = endExclusive - runStart;
    if (length >= 3 && runStart < endExclusive) {
      const first = steps[runStart];
      loops.push({
        fromStep: runStart,
        toStep: endExclusive - 1,
        iterations: length,
        patternTitle: `${first.action} ${first.target}`.trim(),
        bodySummary: `${first.action} on ${abstractTarget(first.target)}, repeated ${length} times`,
      });
      skeleton.push(first);
    } else {
      for (let i = runStart; i < endExclusive; i++) {
        skeleton.push(steps[i]);
      }
    }
    runStart = -1;
    runKey = "";
  };

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const key = `${step.action.toLowerCase()}|${abstractTarget(step.target)}`;
    if (runStart >= 0 && key === runKey) continue;
    flush(i);
    runStart = i;
    runKey = key;
  }
  flush(steps.length);
  return { loops, skeleton };
}

// ---------------------------------------------------------------------------
// Parameter inference
// ---------------------------------------------------------------------------

export function inferVaryingParameters(demos: readonly Demonstration[]): readonly InferredParameter[] {
  const parameters: InferredParameter[] = [];
  if (demos.length === 0) return parameters;
  const maxLen = demos.reduce((m, d) => Math.max(m, d.steps.length), 0);

  for (let position = 0; position < maxLen; position++) {
    const column = demos
      .map((demo) => (position < demo.steps.length ? demo.steps[position] : null))
      .filter((step): step is DemoStep => step !== null);
    if (column.length < demos.length) continue;
    const action = column[0].action.toLowerCase();
    const actionsDiffer = column.some((step) => step.action.toLowerCase() !== action);
    if (actionsDiffer) continue;

    const inputs = column.map((step) => step.input);
    const targets = column.map((step) => step.target);
    const abstractTargets = targets.map((t) => abstractTarget(t));
    const targetsVary = new Set(abstractTargets).size === 1 && new Set(targets).size > 1;

    if (targetsVary) {
      parameters.push({
        name: `${action}Target`,
        type: FieldType.String,
        source: ParameterSource.VariesAcrossDemos,
        examples: dedupeExamples(targets),
        confidence: column.length > 2 ? 0.85 : 0.7,
        needsConfirmation: column.length < 3,
        description: `the ${action} target; the shape was stable while the concrete value changed across demonstrations`,
      });
      continue;
    }

    const allTyped = inputs.every((input) => input.length > 0);
    if (!allTyped) continue;
    const uniqueInputs = new Set(inputs);
    if (uniqueInputs.size === 1) {
      parameters.push({
        name: `${action}Value`,
        type: FieldType.String,
        source: ParameterSource.Constant,
        examples: dedupeExamples(inputs),
        confidence: 0.95,
        needsConfirmation: false,
        description: `the value typed at the ${action} step; identical in every demonstration, kept as a default`,
      });
    } else {
      parameters.push({
        name: `${action}Value`,
        type: FieldType.String,
        source: ParameterSource.UserSupplied,
        examples: dedupeExamples(inputs),
        confidence: column.length > 2 ? 0.8 : 0.65,
        needsConfirmation: column.length < 3,
        description: `the value typed at the ${action} step; supplied fresh on every run`,
      });
    }
  }
  return parameters;
}

function dedupeExamples(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= 5) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preconditions and failure branches
// ---------------------------------------------------------------------------

export function inferPreconditions(demos: readonly Demonstration[]): readonly InferredPrecondition[] {
  const out: InferredPrecondition[] = [];
  const contextTags = new Set<string>();
  for (const demo of demos) {
    for (const tag of demo.context) contextTags.add(tag.toLowerCase());
  }
  for (const tag of contextTags) {
    out.push({
      statement: `"${tag}" is available and signed in before the run starts`,
      confidence: 0.7,
      needsConfirmation: true,
      evidence: `recorded context tag "${tag}"`,
    });
  }
  const first = demos.length > 0 ? demos[0].steps[0] : undefined;
  if (first !== undefined && first.observed.length > 0) {
    out.push({
      statement: `the first step succeeds as observed ("${first.observed}")`,
      confidence: 0.75,
      needsConfirmation: false,
      evidence: "observation recorded with the first demonstration step",
    });
  }
  const errored = demos.some((demo) => demo.steps.some((step) => step.outcome === "error"));
  if (errored) {
    out.push({
      statement: "steps that errored during recording are assumed to succeed on a clean run",
      confidence: 0.5,
      needsConfirmation: true,
      evidence: "at least one recorded step finished with an error outcome",
    });
  }
  return out;
}

export function inferFailureBranches(demos: readonly Demonstration[]): readonly FailureBranch[] {
  const branches: FailureBranch[] = [];
  const seenTriggers = new Set<string>();
  for (const demo of demos) {
    for (let i = 0; i < demo.steps.length; i++) {
      const step = demo.steps[i];
      if (step.outcome === "error") {
        const trigger = step.observed.length > 0 ? step.observed : `${step.action} failed`;
        if (seenTriggers.has(trigger)) continue;
        seenTriggers.add(trigger);
        const next = i + 1 < demo.steps.length ? demo.steps[i + 1] : undefined;
        const healed = next !== undefined && next.outcome !== "error";
        branches.push({
          atStep: step.index,
          trigger,
          recovery: healed
            ? `repeat "${next.action} ${next.target}" and continue`
            : "stop and ask the user how to proceed",
          observed: step.observed,
        });
      } else if (step.outcome === "undo") {
        const trigger = "a step was rolled back";
        if (seenTriggers.has(trigger)) continue;
        seenTriggers.add(trigger);
        branches.push({
          atStep: step.index,
          trigger,
          recovery: "re-run from the previous step with the corrected value",
          observed: step.observed,
        });
      }
    }
  }
  return branches;
}

// ---------------------------------------------------------------------------
// Guard placement
// ---------------------------------------------------------------------------

export function guardsForSteps(steps: readonly NormalizedStep[]): readonly GuardDirective[] {
  const guards: GuardDirective[] = [];
  const firstIrreversible = steps.findIndex((s) => s.safety === SafetyClass.Irreversible);
  const firstBounded = steps.findIndex((s) => s.safety === SafetyClass.Bounded);
  if (firstIrreversible >= 0) {
    guards.push(
      guard(
        firstIrreversible,
        GuardKind.AskBeforeIrreversible,
        `step ${firstIrreversible} ("${steps[firstIrreversible].title}") cannot be undone`,
      ),
    );
  }
  if (firstBounded >= 0) {
    guards.push(
      guard(
        firstBounded,
        GuardKind.AskOncePerRun,
        `step ${firstBounded} ("${steps[firstBounded].title}") leaves the machine; confirm once per run`,
      ),
    );
  }
  if (steps.length >= 6 && firstIrreversible >= 0) {
    guards.push(
      guard(0, GuardKind.DryRunFirst, "the flow is long and ends in an irreversible step; show a dry run first"),
    );
  }
  return guards;
}

export function directivesFromRules(
  rules: readonly GuardRule[],
  steps: readonly NormalizedStep[],
): readonly GuardDirective[] {
  const directives: GuardDirective[] = [];
  for (const rule of rules) {
    const index = indexForGuardTrigger(rule.trigger, steps);
    if (index < 0) continue;
    if (rule.kind === GuardKind.ConfirmPhrase) {
      directives.push(guard(index, rule.kind, rule.reason, "I CONFIRM THIS STEP"));
    } else {
      directives.push(guard(index, rule.kind, rule.reason));
    }
  }
  return directives;
}

function indexForGuardTrigger(trigger: GuardTriggerValue, steps: readonly NormalizedStep[]): number {
  if (trigger === "always") return steps.length > 0 ? 0 : -1;
  const wanted = trigger === "before-irreversible" ? SafetyClass.Irreversible : SafetyClass.Bounded;
  return steps.findIndex((s) => s.safety === wanted);
}

// ---------------------------------------------------------------------------
// Naming and description
// ---------------------------------------------------------------------------

export interface GeneratedIdentity {
  readonly name: string;
  readonly description: string;
}

const IDENTITY_STOPWORDS = new Set(["a", "an", "the", "to", "for", "of", "and", "or", "with", "into", "from", "my"]);

export function generateSkillIdentity(demos: readonly Demonstration[]): GeneratedIdentity {
  const goal = demos.length > 0 ? demos[0].goal.trim() : "";
  const words = goal
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !IDENTITY_STOPWORDS.has(w))
    .slice(0, 4);
  const name = words.length > 0 ? words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") : "Recorded Skill";

  const verbCounts = new Map<string, number>();
  for (const demo of demos) {
    for (const step of demo.steps) {
      const verb = step.action.toLowerCase();
      verbCounts.set(verb, (verbCounts.get(verb) ?? 0) + 1);
    }
  }
  const topVerbs = [...verbCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([verb]) => verb);
  const stepCount = demos.reduce((sum, demo) => sum + demo.steps.length, 0);
  const description =
    goal.length > 0
      ? `${goal.charAt(0).toUpperCase() + goal.slice(1)}. Learned from ${demos.length} demonstration(s) and ${stepCount} recorded steps; dominant actions: ${topVerbs.join(", ")}.`
      : `Learned from ${demos.length} demonstration(s) and ${stepCount} recorded steps; dominant actions: ${topVerbs.join(", ")}.`;
  return { name, description };
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

export interface AssembleInput {
  readonly compilerId: string;
  readonly demos: readonly Demonstration[];
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly steps: readonly NormalizedStep[];
  readonly parameters: readonly InferredParameter[];
  readonly guards: readonly GuardDirective[];
  readonly energy: EnergyDefaults;
  readonly now: number;
  readonly category?: string;
  readonly extraFindings?: readonly string[];
}

export function assembleCompiledSkill(input: AssembleInput): StageResult<CompiledSkill> {
  if (input.demos.length === 0) {
    return err(
      compileFailure(
        "no demonstrations to compile",
        "record at least one finished demonstration before compiling",
        ImportErrorCode.NotEnoughDemos,
      ),
    );
  }
  if (input.steps.length === 0) {
    return err(
      compileFailure(
        `compiler "${input.compilerId}" produced no steps`,
        "this compiler needs demonstrations with more structure",
        ImportErrorCode.NoSteps,
      ),
    );
  }
  const steps = input.steps.map((step, i) => ({ ...step, index: i }));
  const safety = steps.reduce<SafetyClassValue>(
    (acc, step) => (SAFETY_ORDER.indexOf(step.safety) > SAFETY_ORDER.indexOf(acc) ? step.safety : acc),
    SafetyClass.ReadOnly,
  );
  const consistency = consistencyAcross(input.demos);
  const confidence = confidenceFromSupport(input.demos.length, consistency);

  const allSteps = input.demos.flatMap((demo) => demo.steps);
  const folded = foldDemoSteps(allSteps);

  const preconditions = inferPreconditions(input.demos);
  const failureBranches = inferFailureBranches(input.demos);

  const confirmations: ConfirmationFlag[] = [];
  for (const parameter of input.parameters) {
    if (parameter.needsConfirmation || parameter.confidence < 0.7) {
      confirmations.push({
        part: parameter.name,
        kind: ConfirmationKind.Parameter,
        reason: parameter.needsConfirmation
          ? `only ${input.demos.length} demonstration(s) support this parameter`
          : `confidence ${parameter.confidence} is below the 0.7 review bar`,
      });
    }
  }
  for (const precondition of preconditions) {
    if (precondition.needsConfirmation) {
      confirmations.push({
        part: precondition.statement,
        kind: ConfirmationKind.Precondition,
        reason: `inferred from ${precondition.evidence}`,
      });
    }
  }
  for (const guardDirective of input.guards) {
    confirmations.push({
      part: `guard before step ${guardDirective.beforeStep}`,
      kind: ConfirmationKind.Guard,
      reason: guardDirective.reason,
    });
  }
  for (const finding of input.extraFindings ?? []) {
    confirmations.push({ part: input.compilerId, kind: ConfirmationKind.Step, reason: finding });
  }

  const draft: NormalizedSkill = {
    key: input.key,
    name: input.name,
    version: "0.1.0",
    description: input.description,
    category: input.category ?? "taught",
    triggers: [input.key.replace(/-/g, " "), input.name.toLowerCase()],
    steps,
    inputs: input.parameters.map((parameter) => ({
      name: parameter.name,
      type: parameter.type,
      required: parameter.source !== ParameterSource.Constant,
      description: parameter.description,
    })),
    outputs: [
      { name: "result", type: FieldType.Object, required: true, description: "the skill result artifact" },
      { name: "succeeded", type: FieldType.Boolean, required: true, description: "whether the run completed" },
    ],
    safety,
    origin: {
      formatId: TEACH_DEMO_FORMAT_ID,
      url: "",
      importedAt: input.now,
      via: "teach",
      sourceRef: input.demos.map((demo) => demo.id).join("+"),
    },
    namespaces: [],
    spoonCost: input.energy.spoonCostPerRun,
    expectedDurationMs: input.energy.expectedDurationMs,
  };

  return ok({
    draft,
    parameters: input.parameters,
    loops: folded.loops,
    guards: input.guards.length > 0 ? input.guards : guardsForSteps(steps),
    failureBranches,
    preconditions,
    confidence,
    confirmations,
    derivedFrom: input.demos.map((demo) => demo.id),
    compilerId: input.compilerId,
  });
}

const SAFETY_ORDER: readonly SafetyClassValue[] = [
  SafetyClass.ReadOnly,
  SafetyClass.Reversible,
  SafetyClass.Bounded,
  SafetyClass.Irreversible,
];

// ---------------------------------------------------------------------------
// Pattern matching and step conversion
// ---------------------------------------------------------------------------

export function patternMatchScore(
  compilerId: string,
  pattern: CompilerPattern,
  demos: readonly Demonstration[],
): CompilerMatch {
  const steps = demos.flatMap((demo) => demo.steps);
  if (demos.length === 0 || steps.length === 0) {
    return { compilerId, score: 0, reasons: ["no demonstration steps to match"] };
  }
  const verbs = new Set(pattern.actionVerbs.map((verb) => verb.toLowerCase()));
  const verbHits = steps.filter((step) => verbs.has(step.action.toLowerCase())).length;
  const hints = pattern.targetHints.map((hint) => hint.toLowerCase());
  const hintHits = steps.filter((step) => {
    const target = step.target.toLowerCase();
    return hints.some((hint) => target.includes(hint));
  }).length;
  const counts = demos.map((demo) => demo.steps.length);
  const mean = counts.reduce((sum, n) => sum + n, 0) / counts.length;
  const bandCenter = (pattern.minSteps + pattern.maxSteps) / 2;
  const lengthFit =
    mean >= pattern.minSteps && mean <= pattern.maxSteps
      ? 1
      : clamp01(1 - Math.abs(mean - bandCenter) / Math.max(1, pattern.maxSteps));
  const score = clamp01(0.45 * (verbHits / steps.length) + 0.35 * (hintHits / steps.length) + 0.2 * lengthFit);
  return {
    compilerId,
    score: Math.round(score * 100) / 100,
    reasons: [
      `${verbHits}/${steps.length} steps used the expected verbs (${pattern.actionVerbs.slice(0, 4).join(", ")})`,
      `${hintHits}/${steps.length} step targets carried a declared hint (${pattern.targetHints.slice(0, 3).join(", ")})`,
      `demonstrations averaged ${Math.round(mean * 10) / 10} steps against the ${pattern.minSteps}-${pattern.maxSteps} band`,
    ],
  };
}

export function normalizedDemoStep(index: number, step: DemoStep): NormalizedStep {
  const safety = classifyStepSafety({ action: step.action, target: step.target, detail: step.observed });
  return normalizedStep(
    index,
    `${step.action.charAt(0).toUpperCase() + step.action.slice(1)} ${step.target}`.trim(),
    step.observed.length > 0 ? `observed: ${step.observed}` : `recorded ${step.action} on ${step.target}`,
    step.action.toLowerCase(),
    step.target,
    safety,
  );
}

// ---------------------------------------------------------------------------
// The generic compiler
// ---------------------------------------------------------------------------

export function compileDemonstrations(
  demos: readonly Demonstration[],
  options: CompileOptions = DEFAULT_COMPILE_OPTIONS,
): StageResult<CompiledSkill> {
  if (demos.length === 0) {
    return err(
      compileFailure(
        "no demonstrations to compile",
        "record at least one finished demonstration before compiling",
        ImportErrorCode.NotEnoughDemos,
      ),
    );
  }
  let representative = demos[0];
  let bestScore = -1;
  for (const demo of demos) {
    const skeleton = demoSkeleton(demo);
    const score =
      demos.reduce((sum, other) => sum + skeletonSimilarity(skeleton, demoSkeleton(other)), 0) / demos.length;
    if (score > bestScore) {
      bestScore = score;
      representative = demo;
    }
  }

  const identity = generateSkillIdentity(demos);
  const steps: NormalizedStep[] = [];
  let previousKey = "";
  for (const step of representative.steps) {
    const key = `${step.action.toLowerCase()}|${abstractTarget(step.target)}`;
    if (key === previousKey) continue;
    previousKey = key;
    const safety = classifyStepSafety({ action: step.action, target: step.target, detail: step.observed });
    steps.push(
      normalizedStep(
        steps.length,
        `${step.action.charAt(0).toUpperCase() + step.action.slice(1)} ${step.target}`.trim(),
        step.observed.length > 0 ? `observed: ${step.observed}` : `recorded ${step.action} on ${step.target}`,
        step.action.toLowerCase(),
        step.target,
        safety,
      ),
    );
  }

  const parameters = inferVaryingParameters(demos);
  const guards = guardsForSteps(steps);
  const spoonEstimate = steps.reduce((sum: Spoons, step) => sum + step.spoonCost, 0);

  return assembleCompiledSkill({
    compilerId: "generic",
    demos,
    key: slugifyKey(identity.name),
    name: identity.name,
    description: identity.description,
    steps,
    parameters,
    guards,
    energy: {
      spoonCostPerRun: Math.round(Math.max(0.25, spoonEstimate) * 100) / 100,
      expectedDurationMs: demos.reduce((sum, demo) => sum + (demo.endedAt - demo.startedAt), 0) / demos.length,
    },
    now: options.now,
  });
}
