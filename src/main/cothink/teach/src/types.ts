/**
 * Shared vocabulary for the teach package.
 *
 * Covers already-fetched import artifacts, parsed and normalized skills,
 * safety classes, recorded demonstrations, compiled drafts, and approval
 * shapes. Everything here is pure: hosts pass in text and timestamps, and
 * failures come back as typed values rather than thrown errors.
 */

import type { Result } from "@co-think/contracts";

export type { Result } from "@co-think/contracts";

// The Result shape comes from contracts. Local constructors keep our own
// failure type (a plain StageFailure) instead of requiring a contracts error.
export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

/** Estimated energy cost of one unit of work. */
export type Spoons = number;

/** Identifier of a format adapter, e.g. "markdown-skill". */
export type FormatId = string;

/** Stable, simple string hash used for deterministic ids. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Clamp a number into [0, 1]. */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

// ---------------------------------------------------------------------------
// Import sources and artifacts
// ---------------------------------------------------------------------------

export const ImportSourceKind = {
  Url: "url",
  Paste: "paste",
  File: "file",
  Recorded: "recorded",
} as const;
export type ImportSourceKindValue = (typeof ImportSourceKind)[keyof typeof ImportSourceKind];

export interface ImportSource {
  readonly kind: ImportSourceKindValue;
  readonly label: string;
  readonly origin?: string;
  readonly retrievedVia?: string;
}

/** Text a host has already fetched; the pipeline never fetches anything. */
export interface FetchedArtifact {
  readonly id: string;
  readonly source: ImportSource;
  readonly url: string;
  readonly contentType: string;
  readonly text: string;
  readonly byteSize: number;
  readonly fetchedAt: EpochMs;
}

export interface MakeArtifactInput {
  readonly source: ImportSource;
  readonly url: string;
  readonly contentType: string;
  readonly text: string;
  readonly fetchedAt: EpochMs;
  readonly id?: string;
}

export function makeArtifact(input: MakeArtifactInput): FetchedArtifact {
  const id = input.id ?? `art_${stableHash(`${input.url}:${input.text}`).toString(36)}`;
  return {
    id,
    source: input.source,
    url: input.url,
    contentType: input.contentType,
    text: input.text,
    byteSize: input.text.length,
    fetchedAt: input.fetchedAt,
  };
}

// ---------------------------------------------------------------------------
// Pipeline stages and typed failures
// ---------------------------------------------------------------------------

export const ImportPipelineStage = {
  Detect: "detect",
  Parse: "parse",
  Normalize: "normalize",
  Adapt: "adapt",
  Vet: "vet",
  Stage: "stage",
  Compile: "compile",
  Install: "install",
} as const;
export type ImportPipelineStageValue = (typeof ImportPipelineStage)[keyof typeof ImportPipelineStage];

export const ImportErrorCode = {
  EmptyArtifact: "empty-artifact",
  UnknownFormat: "unknown-format",
  AmbiguousFormat: "ambiguous-format",
  ParseFailed: "parse-failed",
  MissingName: "missing-name",
  NoSteps: "no-steps",
  UnsafeConstruct: "unsafe-construct",
  CollisionUnresolved: "collision-unresolved",
  VetRejected: "vet-rejected",
  EnergyOverBudget: "energy-over-budget",
  NotEnoughDemos: "not-enough-demos",
  ApprovalMissing: "approval-missing",
  ApprovalMismatch: "approval-mismatch",
  ApprovalExpired: "approval-expired",
} as const;
export type ImportErrorCodeValue = (typeof ImportErrorCode)[keyof typeof ImportErrorCode];

export interface StageFailure {
  readonly stage: ImportPipelineStageValue;
  readonly code: ImportErrorCodeValue;
  readonly message: string;
  readonly hint: string;
  readonly recoverable: boolean;
}

export type StageResult<T> = Result<T, StageFailure>;

export function stageFailure(
  stage: ImportPipelineStageValue,
  code: ImportErrorCodeValue,
  message: string,
  hint: string,
  recoverable = true,
): StageFailure {
  return { stage, code, message, hint, recoverable };
}

export function parseFailure(
  message: string,
  hint: string,
  code: ImportErrorCodeValue = ImportErrorCode.ParseFailed,
): StageFailure {
  return stageFailure(ImportPipelineStage.Parse, code, message, hint);
}

export function compileFailure(
  message: string,
  hint: string,
  code: ImportErrorCodeValue = ImportErrorCode.NotEnoughDemos,
): StageFailure {
  return stageFailure(ImportPipelineStage.Compile, code, message, hint);
}

// ---------------------------------------------------------------------------
// Safety classes
// ---------------------------------------------------------------------------

export const SafetyClass = {
  ReadOnly: "read-only",
  Reversible: "reversible",
  Bounded: "bounded",
  Irreversible: "irreversible",
} as const;
export type SafetyClassValue = (typeof SafetyClass)[keyof typeof SafetyClass];

export const SAFETY_CLASS_ORDER: readonly SafetyClassValue[] = [
  SafetyClass.ReadOnly,
  SafetyClass.Reversible,
  SafetyClass.Bounded,
  SafetyClass.Irreversible,
];

export function maxSafetyClass(a: SafetyClassValue, b: SafetyClassValue): SafetyClassValue {
  return SAFETY_CLASS_ORDER.indexOf(a) >= SAFETY_CLASS_ORDER.indexOf(b) ? a : b;
}

export const SPOON_COST_BY_SAFETY: Readonly<Record<SafetyClassValue, Spoons>> = {
  [SafetyClass.ReadOnly]: 0.25,
  [SafetyClass.Reversible]: 0.5,
  [SafetyClass.Bounded]: 1,
  [SafetyClass.Irreversible]: 2,
};

/** Classify an action verb onto the safety ladder. Unknown verbs are bounded. */
export function classifyActionSafety(action: string): SafetyClassValue {
  const verb = action.trim().toLowerCase().replace(/[^a-z-]/g, "");
  if (verb.length === 0) return SafetyClass.Bounded;
  switch (verb) {
    case "delete":
    case "destroy":
    case "purge":
    case "erase":
    case "wipe":
    case "shred":
    case "format":
    case "drop":
    case "pay":
    case "purchase":
    case "transfer":
    case "wire":
      return SafetyClass.Irreversible;
    case "send":
    case "post":
    case "publish":
    case "submit":
    case "upload":
    case "notify":
    case "invite":
    case "reply":
    case "message":
    case "email":
    case "file":
    case "deploy":
    case "install":
      return SafetyClass.Bounded;
    case "write":
    case "create":
    case "update":
    case "edit":
    case "move":
    case "rename":
    case "tag":
    case "label":
    case "archive":
    case "schedule":
    case "draft":
    case "save":
    case "copy":
    case "paste":
    case "select":
    case "organize":
    case "sync":
    case "merge":
    case "log":
      return SafetyClass.Reversible;
    case "read":
    case "list":
    case "show":
    case "search":
    case "scan":
    case "summarize":
    case "analyze":
    case "open":
    case "view":
    case "fetch":
    case "count":
    case "compare":
    case "verify":
    case "record":
    case "check":
    case "collect":
    case "note":
    case "review":
      return SafetyClass.ReadOnly;
    default:
      return SafetyClass.Bounded;
  }
}

// ---------------------------------------------------------------------------
// Field shapes
// ---------------------------------------------------------------------------

export const FieldType = {
  String: "string",
  Number: "number",
  Boolean: "boolean",
  Enum: "enum",
  List: "list",
  Object: "object",
} as const;
export type FieldTypeValue = (typeof FieldType)[keyof typeof FieldType];

export interface FieldShape {
  readonly name: string;
  readonly type: FieldTypeValue;
  readonly required: boolean;
  readonly description: string;
  readonly options?: readonly string[];
}

export function field(
  name: string,
  type: FieldTypeValue,
  required: boolean,
  description: string,
  options?: readonly string[],
): FieldShape {
  return options === undefined
    ? { name, type, required, description }
    : { name, type, required, description, options };
}

// ---------------------------------------------------------------------------
// Format detection vocabulary
// ---------------------------------------------------------------------------

export const SignatureScope = {
  Anywhere: "anywhere",
  Start: "start",
  FirstLine: "first-line",
  PerLine: "per-line",
  JsonShape: "json-shape",
} as const;
export type SignatureScopeValue = (typeof SignatureScope)[keyof typeof SignatureScope];

export interface FormatSignature {
  readonly label: string;
  readonly pattern: string;
  readonly flags?: string;
  readonly weight: number;
  readonly scope: SignatureScopeValue;
}

export interface SignatureMatch {
  readonly label: string;
  readonly count: number;
}

export interface FormatCandidate {
  readonly formatId: FormatId;
  readonly confidence: number;
  readonly matched: readonly SignatureMatch[];
  readonly missed: readonly string[];
}

export interface FormatDetection {
  readonly artifactId: string;
  readonly candidates: readonly FormatCandidate[];
  readonly winner: FormatCandidate | null;
  readonly decidedBy: string;
}

// ---------------------------------------------------------------------------
// Parsed skills
// ---------------------------------------------------------------------------

export interface ParsedStep {
  readonly index: number;
  readonly title: string;
  readonly detail: string;
  readonly action: string;
  readonly target: string;
  readonly conditional: boolean;
  readonly safety: SafetyClassValue;
}

/** Where a fact in a parsed skill was found. */
export interface EvidenceNote {
  readonly fact: string;
  readonly at: string;
}

export interface ParsedSkill {
  readonly formatId: FormatId;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly steps: readonly ParsedStep[];
  readonly inputs: readonly FieldShape[];
  readonly outputs: readonly FieldShape[];
  readonly safetyHint: SafetyClassValue;
  readonly evidence: readonly EvidenceNote[];
  readonly warnings: readonly string[];
  readonly parseConfidence: number;
}

export interface ParsedSkillDraft {
  readonly formatId: FormatId;
  readonly name: string;
  readonly description: string;
  readonly version?: string;
  readonly triggers: readonly string[];
  readonly steps: readonly ParsedStep[];
  readonly inputs?: readonly FieldShape[];
  readonly outputs?: readonly FieldShape[];
  readonly safetyHint?: SafetyClassValue;
  readonly evidence?: readonly EvidenceNote[];
  readonly warnings?: readonly string[];
  readonly parseConfidence?: number;
}

export function coerceVersion(raw: string | undefined): string {
  if (raw === undefined) return "0.1.0";
  const trimmed = raw.trim().replace(/^v/i, "");
  if (/^\d+(\.\d+){0,3}$/.test(trimmed)) return trimmed;
  return "0.1.0";
}

export function finishParsedSkill(draft: ParsedSkillDraft): StageResult<ParsedSkill> {
  const name = draft.name.trim();
  if (name.length === 0) {
    return err(
      parseFailure(
        "the artifact has no usable skill name",
        "use a document whose first heading or name field identifies the skill",
        ImportErrorCode.MissingName,
      ),
    );
  }
  if (draft.steps.length === 0) {
    return err(
      parseFailure(
        `no steps could be extracted for "${name}"`,
        "make sure the artifact contains a steps list, procedure, or equivalent section",
        ImportErrorCode.NoSteps,
      ),
    );
  }
  const steps = draft.steps.map((step, i) => ({ ...step, index: i }));
  const safetyHint =
    draft.safetyHint ??
    steps.reduce<SafetyClassValue>((acc, s) => maxSafetyClass(acc, s.safety), SafetyClass.ReadOnly);
  return ok({
    formatId: draft.formatId,
    name,
    version: coerceVersion(draft.version),
    description: draft.description.trim(),
    triggers: dedupeLower(draft.triggers),
    steps,
    inputs:
      draft.inputs && draft.inputs.length > 0
        ? draft.inputs
        : [field("target", FieldType.String, true, "what the skill operates on")],
    outputs:
      draft.outputs && draft.outputs.length > 0
        ? draft.outputs
        : [
            field("result", FieldType.Object, true, "the skill result artifact"),
            field("succeeded", FieldType.Boolean, true, "whether the run completed"),
          ],
    safetyHint,
    evidence: draft.evidence ?? [],
    warnings: draft.warnings ?? [],
    parseConfidence: clamp01(draft.parseConfidence ?? 0.7),
  });
}

export function dedupeLower(items: readonly string[], cap = 8): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = item.trim().toLowerCase();
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= cap) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Format adapters
// ---------------------------------------------------------------------------

export interface NormalizationQuirk {
  readonly formatId: FormatId;
  readonly quirk: string;
  readonly handling: string;
}

export interface SampleArtifact {
  readonly label: string;
  readonly contentType: string;
  readonly text: string;
}

export interface FormatAdapter {
  readonly id: FormatId;
  readonly displayName: string;
  readonly description: string;
  readonly signatures: readonly FormatSignature[];
  readonly quirks: readonly NormalizationQuirk[];
  readonly samples: readonly SampleArtifact[];
  parse(artifact: FetchedArtifact): StageResult<ParsedSkill>;
}

// ---------------------------------------------------------------------------
// Normalized skills
// ---------------------------------------------------------------------------

export interface SkillOrigin {
  readonly formatId: FormatId;
  readonly url: string;
  readonly importedAt: EpochMs;
  readonly via: "import" | "teach";
  readonly sourceRef: string;
}

export interface NormalizedStep {
  readonly index: number;
  readonly title: string;
  readonly detail: string;
  readonly action: string;
  readonly target: string;
  readonly conditional: boolean;
  readonly safety: SafetyClassValue;
  readonly spoonCost: Spoons;
}

export function normalizedStep(
  index: number,
  title: string,
  detail: string,
  action: string,
  target: string,
  safety: SafetyClassValue,
  spoonCost?: Spoons,
  conditional = false,
): NormalizedStep {
  return {
    index,
    title,
    detail,
    action,
    target,
    conditional,
    safety,
    spoonCost: spoonCost ?? SPOON_COST_BY_SAFETY[safety],
  };
}

export interface NormalizedSkill {
  readonly key: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly category: string;
  readonly triggers: readonly string[];
  readonly steps: readonly NormalizedStep[];
  readonly inputs: readonly FieldShape[];
  readonly outputs: readonly FieldShape[];
  readonly safety: SafetyClassValue;
  readonly origin: SkillOrigin;
  readonly namespaces: readonly string[];
  readonly spoonCost: Spoons;
  readonly expectedDurationMs: number;
}

// ---------------------------------------------------------------------------
// Vetting vocabulary
// ---------------------------------------------------------------------------

export const ForbiddenZone = {
  Secrets: "secrets",
  Money: "money",
  IrreversibleDelete: "irreversible-delete",
  ExternalSend: "external-send",
  SystemConfig: "system-config",
} as const;
export type ForbiddenZoneValue = (typeof ForbiddenZone)[keyof typeof ForbiddenZone];

export interface ForbiddenZoneRule {
  readonly zone: ForbiddenZoneValue;
  readonly pattern: string;
  readonly action: "block" | "flag";
  readonly rationale: string;
}

export interface ForbiddenZoneHit {
  readonly zone: ForbiddenZoneValue;
  readonly pattern: string;
  readonly stepIndex: number;
  readonly excerpt: string;
  readonly action: "blocked" | "flagged";
}

export const StepVerdictKind = {
  Pass: "pass",
  Guard: "guard",
  Ask: "ask",
  Block: "block",
} as const;
export type StepVerdictValue = (typeof StepVerdictKind)[keyof typeof StepVerdictKind];

export interface StepVerdict {
  readonly index: number;
  readonly title: string;
  readonly safety: SafetyClassValue;
  readonly verdict: StepVerdictValue;
  readonly reasons: readonly string[];
}

export type VetFindingSeverity = "info" | "warn" | "error";

export interface VetFinding {
  readonly severity: VetFindingSeverity;
  readonly code: string;
  readonly message: string;
  readonly stepIndex?: number;
}

export interface EnergyFit {
  readonly estimated: Spoons;
  readonly budget: Spoons;
  readonly fits: boolean;
  readonly headroom: Spoons;
  readonly warnings: readonly string[];
}

export const OverallVerdict = {
  Pass: "pass",
  PassWithGuards: "pass-with-guards",
  NeedsApproval: "needs-approval",
  Reject: "reject",
} as const;
export type OverallVerdictValue = (typeof OverallVerdict)[keyof typeof OverallVerdict];

export interface VetReport {
  readonly skillKey: string;
  readonly overall: OverallVerdictValue;
  readonly steps: readonly StepVerdict[];
  readonly findings: readonly VetFinding[];
  readonly forbidden: readonly ForbiddenZoneHit[];
  readonly energy: EnergyFit;
  readonly autoApprovable: boolean;
  readonly summary: string;
}

export interface VetPolicy {
  readonly energyBudgetSpoons: Spoons;
  readonly allowExternal: boolean;
  readonly strictness: "relaxed" | "standard" | "strict";
  readonly forbidden: readonly ForbiddenZoneRule[];
}

// ---------------------------------------------------------------------------
// Teach mode: demonstrations and sessions
// ---------------------------------------------------------------------------

export const DemoOutcome = {
  Ok: "ok",
  Error: "error",
  Undo: "undo",
  Skip: "skip",
} as const;
export type DemoOutcomeValue = (typeof DemoOutcome)[keyof typeof DemoOutcome];

export interface DemoStep {
  readonly index: number;
  readonly action: string;
  readonly target: string;
  readonly input: string;
  readonly observed: string;
  readonly durationMs: number;
  readonly spoonCost: Spoons;
  readonly outcome: DemoOutcomeValue;
}

export function demoStep(
  index: number,
  action: string,
  target: string,
  input: string,
  observed: string,
  durationMs: number,
  spoonCost: Spoons,
  outcome: DemoOutcomeValue = DemoOutcome.Ok,
): DemoStep {
  return { index, action, target, input, observed, durationMs, spoonCost, outcome };
}

export type TeachOutcomeValue = "success" | "partial" | "failed";

export interface Demonstration {
  readonly id: string;
  readonly goal: string;
  readonly steps: readonly DemoStep[];
  readonly startedAt: EpochMs;
  readonly endedAt: EpochMs;
  readonly context: readonly string[];
  readonly outcome: TeachOutcomeValue;
}

export function demonstration(
  id: string,
  goal: string,
  steps: readonly DemoStep[],
  startedAt: EpochMs,
  endedAt: EpochMs,
  context: readonly string[],
  outcome: TeachOutcomeValue,
): Demonstration {
  return { id, goal, steps, startedAt, endedAt, context, outcome };
}

export const TeachModeKind = {
  Live: "live",
  Import: "import",
  Hybrid: "hybrid",
} as const;
export type TeachModeKindValue = (typeof TeachModeKind)[keyof typeof TeachModeKind];

export const TeachSessionState = {
  Recording: "recording",
  Reviewing: "reviewing",
  Compiled: "compiled",
  Installed: "installed",
  Discarded: "discarded",
} as const;
export type TeachSessionStateValue = (typeof TeachSessionState)[keyof typeof TeachSessionState];

export interface TeachSession {
  readonly id: string;
  readonly title: string;
  readonly mode: TeachModeKindValue;
  readonly createdAt: EpochMs;
  readonly state: TeachSessionStateValue;
  readonly goal: string;
  readonly context: readonly string[];
  readonly demoStartedAt: EpochMs;
  readonly recording: readonly DemoStep[];
  readonly demonstrations: readonly Demonstration[];
  readonly compiled: CompiledSkill | null;
  readonly notes: readonly string[];
}

// ---------------------------------------------------------------------------
// Compilation
// ---------------------------------------------------------------------------

export const ParameterSource = {
  VariesAcrossDemos: "varies-across-demos",
  UserSupplied: "user-supplied",
  Constant: "constant",
} as const;
export type ParameterSourceValue = (typeof ParameterSource)[keyof typeof ParameterSource];

export interface InferredParameter {
  readonly name: string;
  readonly type: FieldTypeValue;
  readonly source: ParameterSourceValue;
  readonly examples: readonly string[];
  readonly confidence: number;
  readonly needsConfirmation: boolean;
  readonly description: string;
}

export interface FoldedLoop {
  readonly fromStep: number;
  readonly toStep: number;
  readonly iterations: number;
  readonly patternTitle: string;
  readonly bodySummary: string;
}

export const GuardKind = {
  AskBeforeIrreversible: "ask-before-irreversible",
  AskOncePerRun: "ask-once-per-run",
  ConfirmPhrase: "confirm-phrase",
  DryRunFirst: "dry-run-first",
} as const;
export type GuardKindValue = (typeof GuardKind)[keyof typeof GuardKind];

export interface GuardDirective {
  readonly beforeStep: number;
  readonly kind: GuardKindValue;
  readonly reason: string;
  readonly phrase?: string;
}

export function guard(beforeStep: number, kind: GuardKindValue, reason: string, phrase?: string): GuardDirective {
  return phrase === undefined ? { beforeStep, kind, reason } : { beforeStep, kind, reason, phrase };
}

export interface FailureBranch {
  readonly atStep: number;
  readonly trigger: string;
  readonly recovery: string;
  readonly observed: string;
}

export interface InferredPrecondition {
  readonly statement: string;
  readonly confidence: number;
  readonly needsConfirmation: boolean;
  readonly evidence: string;
}

export const ConfirmationKind = {
  Parameter: "parameter",
  Precondition: "precondition",
  Step: "step",
  Guard: "guard",
} as const;
export type ConfirmationKindValue = (typeof ConfirmationKind)[keyof typeof ConfirmationKind];

/** A part of a compiled draft that a person should confirm before install. */
export interface ConfirmationFlag {
  readonly part: string;
  readonly kind: ConfirmationKindValue;
  readonly reason: string;
}

export interface CompiledSkill {
  readonly draft: NormalizedSkill;
  readonly parameters: readonly InferredParameter[];
  readonly loops: readonly FoldedLoop[];
  readonly guards: readonly GuardDirective[];
  readonly failureBranches: readonly FailureBranch[];
  readonly preconditions: readonly InferredPrecondition[];
  readonly confidence: number;
  readonly confirmations: readonly ConfirmationFlag[];
  readonly derivedFrom: readonly string[];
  readonly compilerId: string;
}

export interface CompileOptions {
  readonly now: EpochMs;
  readonly authorNote?: string;
}

export const DEFAULT_COMPILE_OPTIONS: CompileOptions = { now: 0 };
export const COMPILER_MATCH_THRESHOLD = 0.6;

// ---------------------------------------------------------------------------
// Compiler declarations
// ---------------------------------------------------------------------------

export interface CompilerPattern {
  readonly actionVerbs: readonly string[];
  readonly targetHints: readonly string[];
  readonly minSteps: number;
  readonly maxSteps: number;
  readonly description: string;
}

export interface ParameterRule {
  readonly parameter: string;
  readonly from: ParameterSourceValue;
  readonly rule: string;
  readonly confidence: number;
}

export const GuardTrigger = {
  BeforeIrreversible: "before-irreversible",
  BeforeBounded: "before-bounded",
  Always: "always",
} as const;
export type GuardTriggerValue = (typeof GuardTrigger)[keyof typeof GuardTrigger];

export interface GuardRule {
  readonly trigger: GuardTriggerValue;
  readonly kind: GuardKindValue;
  readonly reason: string;
}

export interface EnergyDefaults {
  readonly spoonCostPerRun: Spoons;
  readonly expectedDurationMs: number;
}

export interface DemoSample {
  readonly label: string;
  readonly demonstration: Demonstration;
}

export interface CompilerMatch {
  readonly compilerId: string;
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface TeachCompiler {
  readonly id: string;
  readonly displayName: string;
  readonly description: string;
  readonly pattern: CompilerPattern;
  readonly parameterRules: readonly ParameterRule[];
  readonly guardRules: readonly GuardRule[];
  readonly energy: EnergyDefaults;
  readonly samples: readonly DemoSample[];
  matches(demos: readonly Demonstration[]): CompilerMatch;
  compile(demos: readonly Demonstration[], options?: CompileOptions): StageResult<CompiledSkill>;
}

// ---------------------------------------------------------------------------
// Approval flow
// ---------------------------------------------------------------------------

export const ApprovalRequirement = {
  OneTap: "one-tap",
  Review: "review",
  TypedPhrase: "typed-phrase",
} as const;
export type ApprovalRequirementValue = (typeof ApprovalRequirement)[keyof typeof ApprovalRequirement];

export interface SkillDiffSummary {
  readonly headline: string;
  readonly willDo: readonly string[];
  readonly willNotDo: readonly string[];
  readonly asksBefore: readonly string[];
  readonly irreversible: readonly string[];
  readonly energyLine: string;
  readonly paramsLine: string;
}

export type TeachApprovalDecisionValue = "approved" | "rejected" | "expired";

export interface TeachApproval {
  readonly id: string;
  readonly skillKey: string;
  readonly skillName: string;
  readonly version: string;
  readonly diff: SkillDiffSummary;
  readonly requirement: ApprovalRequirementValue;
  readonly confirmationPhrase: string;
  readonly createdAt: EpochMs;
  readonly expiresAt: EpochMs;
  readonly decided: boolean;
  readonly decision: TeachApprovalDecisionValue | null;
  readonly decidedAt?: EpochMs;
  readonly notes: readonly string[];
}

export interface InstalledSkill {
  readonly key: string;
  readonly name: string;
  readonly version: string;
  readonly installedAt: EpochMs;
  readonly origin: SkillOrigin;
}

export const TEACH_DEMO_FORMAT_ID = "teach-demo";

// ---------------------------------------------------------------------------
// Narrowing helpers for JSON-bearing inputs
// ---------------------------------------------------------------------------

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function asStringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    out.push(item);
  }
  return out;
}

export function asRecordArray(value: unknown): readonly Readonly<Record<string, unknown>>[] | null {
  if (!Array.isArray(value)) return null;
  const out: Readonly<Record<string, unknown>>[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    out.push(item);
  }
  return out;
}

export function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
