/**
 * Universal skill importer.
 *
 * Pure stages: detect, parse, normalize, adapt, vet, stage. Every stage takes
 * typed inputs and returns typed results; user-visible failures are values.
 * `runImportPipeline` chains the stages and records a trace.
 */

import { err, ok } from "./types.js";
import type { EpochMs } from "./types.js";
import {
  ImportErrorCode,
  ImportPipelineStage,
  SafetyClass,
  SPOON_COST_BY_SAFETY,
  coerceVersion,
  dedupeLower,
  stageFailure,
} from "./types.js";
import type {
  CompiledSkill,
  FieldShape,
  FetchedArtifact,
  FormatDetection,
  ImportPipelineStageValue,
  NormalizedSkill,
  NormalizedStep,
  ParsedSkill,
  ParsedStep,
  SafetyClassValue,
  StageFailure,
  StageResult,
  TeachApproval,
  VetPolicy,
  VetReport,
} from "./types.js";
import { detectFormat, parseWithAdapter, slugifyKey } from "./formats.js";
import { classifyStepSafety, DEFAULT_VET_POLICY, vetSkill } from "./vetting.js";
import { createTeachApproval, requirementFor } from "./approval.js";
import { FORMAT_ADAPTERS, formatAdapter } from "./adapters.js";

export interface ImportOptions {
  readonly existingKeys: readonly string[];
  readonly namespacePrefix?: string;
  readonly policy: VetPolicy;
  readonly now: EpochMs;
  readonly minConfidence?: number;
  readonly minLead?: number;
}

export const DEFAULT_IMPORT_OPTIONS: ImportOptions = {
  existingKeys: [],
  policy: DEFAULT_VET_POLICY,
  now: 0,
};

export interface ImportTraceEntry {
  readonly stage: ImportPipelineStageValue;
  readonly ok: boolean;
  readonly detail: string;
}

export interface ImportOutcome {
  readonly ok: boolean;
  readonly detection: FormatDetection | null;
  readonly parsed: ParsedSkill | null;
  readonly normalized: NormalizedSkill | null;
  readonly adapted: NormalizedSkill | null;
  readonly vet: VetReport | null;
  readonly approval: TeachApproval | null;
  readonly failure: StageFailure | null;
  readonly trace: readonly ImportTraceEntry[];
}

export interface AdaptResult {
  readonly skill: NormalizedSkill;
  readonly changes: readonly string[];
}

// ---------------------------------------------------------------------------
// Stage 1: detect
// ---------------------------------------------------------------------------

export function detectStage(
  artifact: FetchedArtifact,
  options: Pick<ImportOptions, "minConfidence" | "minLead"> = {},
): StageResult<FormatDetection> {
  const detection = detectFormat(artifact, FORMAT_ADAPTERS, {
    minConfidence: options.minConfidence,
    minLead: options.minLead,
  });
  if (artifact.text.trim().length === 0) {
    return err(
      stageFailure(
        ImportPipelineStage.Detect,
        ImportErrorCode.EmptyArtifact,
        "the artifact is empty",
        "paste the skill text again; the fetched body came back blank",
      ),
    );
  }
  if (detection.winner === null) {
    const code = detection.decidedBy.startsWith("ambiguous")
      ? ImportErrorCode.AmbiguousFormat
      : ImportErrorCode.UnknownFormat;
    return err(
      stageFailure(
        ImportPipelineStage.Detect,
        code,
        detection.decidedBy,
        "try a more complete artifact, or pick the format manually",
      ),
    );
  }
  return ok(detection);
}

// ---------------------------------------------------------------------------
// Stage 2: parse
// ---------------------------------------------------------------------------

export function parseStage(
  artifact: FetchedArtifact,
  detection: FormatDetection | Pick<FormatDetection, "winner"> | string,
): StageResult<ParsedSkill> {
  const formatId =
    typeof detection === "string" ? detection : detection.winner !== null ? detection.winner.formatId : null;
  if (formatId === null) {
    return err(
      stageFailure(
        ImportPipelineStage.Parse,
        ImportErrorCode.UnknownFormat,
        "no format was detected for this artifact",
        "run detection first or pass a format id explicitly",
      ),
    );
  }
  const adapter = formatAdapter(formatId);
  if (adapter === null) {
    return err(
      stageFailure(
        ImportPipelineStage.Parse,
        ImportErrorCode.UnknownFormat,
        `no adapter is registered for format "${formatId}"`,
        "check the format id against the registered adapters",
      ),
    );
  }
  return parseWithAdapter(adapter, artifact);
}

// ---------------------------------------------------------------------------
// Stage 3: normalize
// ---------------------------------------------------------------------------

export const CATEGORY_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  technical: ["api", "deploy", "build", "test", "code", "dependency", "cli", "git", "config", "env", "backup", "qa"],
  productivity: ["inbox", "todo", "schedule", "email", "form", "report", "meeting", "organize", "file", "rename", "entry"],
  communication: ["reply", "message", "followup", "post", "thread", "digest", "send"],
  finance: ["expense", "invoice", "budget", "payment", "billing", "receipt"],
  health: ["medication", "sleep", "workout", "nutrition"],
  learning: ["research", "study", "citation", "summarize", "notebook", "anki"],
  creative: ["draft", "outline", "story", "design", "photo"],
  home: ["cleaning", "grocery", "maintenance", "inventory"],
};

export function inferCategory(triggers: readonly string[], steps: readonly ParsedStep[]): string {
  const haystack = [...triggers, ...steps.map((step) => `${step.action} ${step.target} ${step.title}`)]
    .join(" ")
    .toLowerCase();
  let best = "technical";
  let bestHits = 0;
  for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    let hits = 0;
    for (const keyword of keywords) {
      if (haystack.includes(keyword)) hits++;
    }
    if (hits > bestHits) {
      bestHits = hits;
      best = category;
    }
  }
  return best;
}

function deriveTriggers(name: string, steps: readonly ParsedStep[]): readonly string[] {
  const fromName = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2);
  const verbs = steps.map((step) => step.action.toLowerCase()).filter((verb) => verb.length > 0);
  return dedupeLower([...fromName, ...verbs]);
}

export function normalizeStage(parsed: ParsedSkill, options: ImportOptions): StageResult<NormalizedSkill> {
  const key = slugifyKey(parsed.name);
  if (key === "skill" && parsed.name.trim().length === 0) {
    return err(
      stageFailure(
        ImportPipelineStage.Normalize,
        ImportErrorCode.MissingName,
        "the parsed skill has no usable name",
        "the artifact needs a heading or name field",
      ),
    );
  }
  const steps: NormalizedStep[] = parsed.steps.map((step, index) => {
    const safety = classifyStepSafety(step);
    return {
      index,
      title: step.title.length > 0 ? step.title : `${step.action} ${step.target}`.trim(),
      detail: step.detail,
      action: step.action.toLowerCase(),
      target: step.target,
      conditional: step.conditional,
      safety,
      spoonCost: SPOON_COST_BY_SAFETY[safety],
    };
  });
  const triggers = parsed.triggers.length > 0 ? parsed.triggers : deriveTriggers(parsed.name, parsed.steps);
  const inputs: readonly FieldShape[] = parsed.inputs;
  const outputs: readonly FieldShape[] = parsed.outputs;
  const safety = steps.reduce<SafetyClassValue>(
    (acc, step) => (SAFETY_ORDER.indexOf(step.safety) > SAFETY_ORDER.indexOf(acc) ? step.safety : acc),
    SafetyClass.ReadOnly,
  );
  const spoonCost = Math.round(steps.reduce((sum, step) => sum + step.spoonCost, 0) * 100) / 100;
  const description =
    parsed.description.length > 0 ? parsed.description : `${parsed.name}: ${steps.length} steps imported from ${parsed.formatId}`;
  return ok({
    key,
    name: parsed.name,
    version: coerceVersion(parsed.version),
    description,
    category: inferCategory(triggers, parsed.steps),
    triggers,
    steps,
    inputs,
    outputs,
    safety,
    origin: {
      formatId: parsed.formatId,
      url: "",
      importedAt: options.now,
      via: "import",
      sourceRef: parsed.formatId,
    },
    namespaces: [],
    spoonCost,
    expectedDurationMs: steps.length * 1_500,
  });
}

const SAFETY_ORDER: readonly SafetyClassValue[] = [
  SafetyClass.ReadOnly,
  SafetyClass.Reversible,
  SafetyClass.Bounded,
  SafetyClass.Irreversible,
];

// ---------------------------------------------------------------------------
// Stage 4: adapt
// ---------------------------------------------------------------------------

export function resolveKeyCollision(desired: string, existing: readonly string[]): string {
  const taken = new Set(existing);
  if (!taken.has(desired)) return desired;
  const imported = `${desired}-imported`;
  if (!taken.has(imported)) return imported;
  let n = 2;
  while (taken.has(`${desired}-${n}`)) n++;
  return `${desired}-${n}`;
}

export function applyNamespace(key: string, prefix: string | undefined, existing: readonly string[]): string {
  if (prefix === undefined || prefix.trim().length === 0) return resolveKeyCollision(key, existing);
  return resolveKeyCollision(`${slugifyKey(prefix)}-${key}`, existing);
}

export function remapReferences(text: string, fromName: string, fromKey: string, toName: string): string {
  let out = text;
  if (fromName.length > 0) {
    out = out.replace(new RegExp(escapeRegExp(fromName), "gi"), toName);
  }
  if (fromKey.length > 0 && fromKey !== fromName) {
    out = out.replace(new RegExp(escapeRegExp(fromKey), "gi"), toName);
  }
  return out;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function adaptStage(skill: NormalizedSkill, options: ImportOptions): StageResult<AdaptResult> {
  const changes: string[] = [];
  let key = skill.key;
  const namespaced = applyNamespace(key, options.namespacePrefix, options.existingKeys);
  if (namespaced !== key) {
    if (options.namespacePrefix !== undefined && options.namespacePrefix.length > 0) {
      changes.push(`namespaced key ${key} -> ${namespaced}`);
    } else {
      changes.push(`renamed key ${key} -> ${namespaced} to avoid a collision`);
    }
    key = namespaced;
  }
  const namespaces =
    options.namespacePrefix !== undefined && options.namespacePrefix.length > 0
      ? [...skill.namespaces, options.namespacePrefix]
      : skill.namespaces;

  const oldName = skill.name;
  const steps =
    key !== skill.key
      ? skill.steps.map((step) => ({
          ...step,
          title: remapReferences(step.title, oldName, skill.key, skill.name),
          detail: remapReferences(step.detail, oldName, skill.key, skill.name),
          target: remapReferences(step.target, oldName, skill.key, skill.name),
        }))
      : skill.steps;
  if (steps !== skill.steps) {
    changes.push("remapped self-references in step titles, details, and targets");
  }
  return ok({ skill: { ...skill, key, namespaces, steps }, changes });
}

// ---------------------------------------------------------------------------
// Stage 5: vet
// ---------------------------------------------------------------------------

export function vetStage(
  skill: NormalizedSkill,
  options: Partial<Pick<ImportOptions, "policy">> = {},
): VetReport {
  return vetSkill(skill, options.policy ?? DEFAULT_VET_POLICY);
}

// ---------------------------------------------------------------------------
// Stage 6: stage for approval
// ---------------------------------------------------------------------------

export function stageForApproval(
  skill: NormalizedSkill,
  vet: VetReport,
  compiled: CompiledSkill | undefined,
  options: Partial<Pick<ImportOptions, "now" | "policy">> = {},
): StageResult<TeachApproval> {
  if (vet.overall === "reject") {
    return err(
      stageFailure(
        ImportPipelineStage.Stage,
        ImportErrorCode.VetRejected,
        `vetting refused to install "${skill.name}"`,
        "remove the blocked steps and import again, or adjust the policy",
        false,
      ),
    );
  }
  if (!vet.energy.fits) {
    return err(
      stageFailure(
        ImportPipelineStage.Stage,
        ImportErrorCode.EnergyOverBudget,
        `"${skill.name}" costs ${vet.energy.estimated} spoons, over the ${vet.energy.budget}-spoon budget`,
        "split the skill or raise the energy budget before installing",
      ),
    );
  }
  const approval = createTeachApproval({
    skill,
    vet,
    compiled,
    now: options.now ?? 0,
    notes: [requirementFor(vet) === "one-tap" ? "reversible skill: one tap installs it" : "review the diff before approving"],
  });
  return ok(approval);
}

// ---------------------------------------------------------------------------
// The full pipeline
// ---------------------------------------------------------------------------

export function runImportPipeline(artifact: FetchedArtifact, options: ImportOptions): ImportOutcome {
  const trace: ImportTraceEntry[] = [];
  const record = (stage: ImportPipelineStageValue, okFlag: boolean, detail: string): void => {
    trace.push({ stage, ok: okFlag, detail });
  };

  const detection = detectStage(artifact, options);
  if (!detection.ok) {
    record(ImportPipelineStage.Detect, false, detection.error.message);
    return {
      ok: false,
      detection: null,
      parsed: null,
      normalized: null,
      adapted: null,
      vet: null,
      approval: null,
      failure: detection.error,
      trace,
    };
  }
  record(
    ImportPipelineStage.Detect,
    true,
    `${detection.value.winner?.formatId ?? "none"} (${detection.value.winner?.confidence.toFixed(2) ?? "0"} confidence)`,
  );

  const parsed = parseStage(artifact, detection.value);
  if (!parsed.ok) {
    record(ImportPipelineStage.Parse, false, parsed.error.message);
    return {
      ok: false,
      detection: detection.value,
      parsed: null,
      normalized: null,
      adapted: null,
      vet: null,
      approval: null,
      failure: parsed.error,
      trace,
    };
  }
  record(
    ImportPipelineStage.Parse,
    true,
    `${parsed.value.name}: ${parsed.value.steps.length} steps, confidence ${parsed.value.parseConfidence.toFixed(2)}`,
  );

  const normalized = normalizeStage(parsed.value, options);
  if (!normalized.ok) {
    record(ImportPipelineStage.Normalize, false, normalized.error.message);
    return {
      ok: false,
      detection: detection.value,
      parsed: parsed.value,
      normalized: null,
      adapted: null,
      vet: null,
      approval: null,
      failure: normalized.error,
      trace,
    };
  }
  record(
    ImportPipelineStage.Normalize,
    true,
    `${normalized.value.key} v${normalized.value.version}, category ${normalized.value.category}`,
  );

  const adapted = adaptStage(normalized.value, options);
  if (!adapted.ok) {
    record(ImportPipelineStage.Adapt, false, adapted.error.message);
    return {
      ok: false,
      detection: detection.value,
      parsed: parsed.value,
      normalized: normalized.value,
      adapted: null,
      vet: null,
      approval: null,
      failure: adapted.error,
      trace,
    };
  }
  record(
    ImportPipelineStage.Adapt,
    true,
    adapted.value.changes.length > 0 ? adapted.value.changes.join("; ") : "no adaptation needed",
  );

  const vet = vetStage(adapted.value.skill, options);
  record(ImportPipelineStage.Vet, vet.overall !== "reject", vet.summary);

  const approval = stageForApproval(adapted.value.skill, vet, undefined, options);
  if (!approval.ok) {
    record(ImportPipelineStage.Stage, false, approval.error.message);
    return {
      ok: false,
      detection: detection.value,
      parsed: parsed.value,
      normalized: normalized.value,
      adapted: adapted.value.skill,
      vet,
      approval: null,
      failure: approval.error,
      trace,
    };
  }
  record(ImportPipelineStage.Stage, true, `staged ${approval.value.requirement} approval for "${approval.value.skillName}"`);

  return {
    ok: true,
    detection: detection.value,
    parsed: parsed.value,
    normalized: normalized.value,
    adapted: adapted.value.skill,
    vet,
    approval: approval.value,
    failure: null,
    trace,
  };
}
