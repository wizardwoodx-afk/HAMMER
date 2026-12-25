import { describe, expect, it } from "vitest";
import {
  ApprovalRequirement,
  ConfirmationKind,
  DEFAULT_IMPORT_OPTIONS,
  FieldType,
  FORMAT_ADAPTERS,
  GuardKind,
  ImportErrorCode,
  ImportSourceKind,
  SafetyClass,
  TeachModeKind,
  TeachSessionState,
  classifyActionSafety,
  compileDemonstrations,
  createTeachApproval,
  decideTeachApproval,
  demoStep,
  demonstration,
  detectFormat,
  detectStage,
  adaptStage,
  field,
  finishParsedSkill,
  makeArtifact,
  normalizedStep,
  parseMarkdownSkill,
  resolveKeyCollision,
  runImportPipeline,
  stageForApproval,
  stepFromLine,
  TeachMode,
  vetSkill,
} from "@co-think/teach";
import type { FetchedArtifact, NormalizedSkill, StageResult, ParsedSkill, CompiledSkill } from "@co-think/teach";

const MD = `# Trip Planner
Plan a day trip around energy and weather.

## Steps
1. Read the weather forecast — note rain windows.
2. Draft the itinerary.

Triggers: trip, plan`;

function artifact(text: string, contentType = "text/markdown"): FetchedArtifact {
  return makeArtifact({
    source: { kind: ImportSourceKind.Paste, label: "pasted text" },
    url: "paste://import",
    contentType,
    text,
    fetchedAt: 0,
  });
}

function sampleSkill(overrides: Partial<NormalizedSkill> = {}): NormalizedSkill {
  return {
    key: "trip-planner",
    name: "Trip Planner",
    version: "1.0.0",
    description: "Plan a trip",
    category: "productivity",
    triggers: ["trip"],
    steps: [normalizedStep(0, "Read the forecast", "check rain", "read", "forecast", SafetyClass.ReadOnly)],
    inputs: [field("target", FieldType.String, true, "what to operate on")],
    outputs: [field("result", FieldType.Object, true, "result artifact")],
    safety: SafetyClass.ReadOnly,
    origin: { formatId: "markdown-skill", url: "", importedAt: 0, via: "import", sourceRef: "test" },
    namespaces: [],
    spoonCost: 0.25,
    expectedDurationMs: 1500,
    ...overrides,
  };
}

describe("classifyActionSafety", () => {
  it("places verbs on the blast-radius ladder", () => {
    expect(classifyActionSafety("read")).toBe(SafetyClass.ReadOnly);
    expect(classifyActionSafety("write")).toBe(SafetyClass.Reversible);
    expect(classifyActionSafety("send")).toBe(SafetyClass.Bounded);
    expect(classifyActionSafety("delete")).toBe(SafetyClass.Irreversible);
    expect(classifyActionSafety("unrecognized-verb")).toBe(SafetyClass.Bounded);
  });
});

describe("format detection", () => {
  it("decides markdown and json artifacts by their signatures", () => {
    const mdDetection = detectFormat(artifact(MD), FORMAT_ADAPTERS);
    expect(mdDetection.winner?.formatId).toBe("markdown-skill");
    expect(mdDetection.winner?.confidence).toBeGreaterThan(0.45);

    const parsed = parseMarkdownSkill(artifact(MD));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.formatId).toBe("markdown-skill");
    expect(parsed.value.name).toBe("Trip Planner");
    expect(parsed.value.steps).toHaveLength(2);
    expect(parsed.value.triggers).toEqual(["trip", "plan"]);
    expect(parsed.value.steps[0].action).toBe("read");

    const jsonText = '{"name":"Battery Check","steps":["walk the house","tag devices"],"triggers":["battery"]}';
    const detection = detectStage(artifact(jsonText, "application/json"));
    expect(detection.ok).toBe(true);
    if (detection.ok) expect(detection.value.winner?.formatId).toBe("json-skill");
  });

  it("rejects empty artifacts and artifacts below the confidence floor", () => {
    const empty = detectStage(artifact(""));
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe(ImportErrorCode.EmptyArtifact);

    const unknown = detectStage(artifact("just some plain prose with no structure"));
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe(ImportErrorCode.UnknownFormat);
  });

  it("derives steps and default schemas through finishParsedSkill", () => {
    const step = stepFromLine(0, "Read the ledger");
    const finished = finishParsedSkill({
      formatId: "test",
      name: "  Ledger Check  ",
      description: "check the ledger",
      triggers: ["LEDGER", "ledger", "check"],
      steps: [step],
    });
    expect(finished.ok).toBe(true);
    if (!finished.ok) return;
    expect(finished.value.name).toBe("Ledger Check");
    expect(finished.value.version).toBe("0.1.0");
    expect(finished.value.triggers).toEqual(["ledger", "check"]);
    expect(finished.value.inputs[0].name).toBe("target");
    expect(finished.value.outputs.map((f) => f.name)).toEqual(["result", "succeeded"]);

    const noSteps = finishParsedSkill({ formatId: "test", name: "Empty", description: "", triggers: [], steps: [] });
    expect(noSteps.ok).toBe(false);
    if (!noSteps.ok) expect(noSteps.error.code).toBe(ImportErrorCode.NoSteps);
  });
});

describe("vetting and approval gates", () => {
  it("routes a clean reversible skill to a one-tap approval", () => {
    const vet = vetSkill(sampleSkill());
    expect(vet.overall).toBe("pass");
    expect(vet.autoApprovable).toBe(true);

    const approval = createTeachApproval({ skill: sampleSkill(), vet, now: 0 });
    expect(approval.requirement).toBe(ApprovalRequirement.OneTap);
    expect(approval.confirmationPhrase).toBe("");
    expect(approval.diff.willNotDo.length).toBeGreaterThan(0);
    expect(approval.expiresAt).toBe(approval.createdAt + 30 * 60_000);
  });

  it("blocks secrets and requires a typed phrase to approve a rejected skill", () => {
    const risky = sampleSkill({
      key: "secret-skill",
      name: "Secret Skill",
      steps: [
        normalizedStep(0, "Copy api key", "read the token from .env", "read", ".env", SafetyClass.ReadOnly),
      ],
    });
    const vet = vetSkill(risky);
    expect(vet.overall).toBe("reject");
    expect(vet.forbidden[0].zone).toBe("secrets");
    expect(vet.steps[0].verdict).toBe("block");

    const approval = createTeachApproval({ skill: risky, vet, now: 0 });
    expect(approval.requirement).toBe(ApprovalRequirement.TypedPhrase);
    expect(approval.confirmationPhrase).toBe("I APPROVE SECRET SKILL");

    const wrong = decideTeachApproval(approval, "approve", 1, "nope");
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error.code).toBe(ImportErrorCode.ApprovalMismatch);

    const right = decideTeachApproval(approval, "approve", 1, approval.confirmationPhrase);
    expect(right.ok).toBe(true);
    if (right.ok) expect(right.value.decision).toBe("approved");
  });

  it("refuses to stage a rejected skill and refuses over-budget energy", () => {
    const risky = sampleSkill({
      steps: [normalizedStep(0, "Copy api key", "read the token", "read", ".env", SafetyClass.ReadOnly)],
    });
    const staged = stageForApproval(risky, vetSkill(risky), undefined, { now: 0 });
    expect(staged.ok).toBe(false);
    if (!staged.ok) expect(staged.error.code).toBe(ImportErrorCode.VetRejected);

    const heavy = sampleSkill({
      steps: [
        normalizedStep(0, "Delete one", "a", "delete", "a", SafetyClass.Irreversible),
        normalizedStep(1, "Delete two", "b", "delete", "b", SafetyClass.Irreversible),
      ],
      spoonCost: 4,
    });
    const overBudget = stageForApproval(heavy, vetSkill(heavy, { ...DEFAULT_IMPORT_OPTIONS.policy, energyBudgetSpoons: 1 }), undefined, { now: 0 });
    expect(overBudget.ok).toBe(false);
    if (!overBudget.ok) expect(overBudget.error.code).toBe(ImportErrorCode.EnergyOverBudget);
  });
});

describe("staged import", () => {
  it("runs every pipeline stage and stages an approval", () => {
    const outcome = runImportPipeline(artifact(MD), { ...DEFAULT_IMPORT_OPTIONS, now: 100 });
    expect(outcome.ok).toBe(true);
    expect(outcome.failure).toBeNull();
    expect(outcome.trace).toHaveLength(6);
    expect(outcome.trace.every((entry) => entry.ok)).toBe(true);
    expect(outcome.adapted?.key).toBe("trip-planner");
    expect(outcome.approval?.requirement).toBe(ApprovalRequirement.OneTap);
  });

  it("stops at staging when vetting blocks the artifact", () => {
    const blockedText = `# Risky Import
A risky import.

## Steps
1. Read the api key from .env — copy it.`;
    const outcome = runImportPipeline(artifact(blockedText), DEFAULT_IMPORT_OPTIONS);
    expect(outcome.ok).toBe(false);
    expect(outcome.approval).toBeNull();
    expect(outcome.failure?.code).toBe(ImportErrorCode.VetRejected);
    expect(outcome.trace.some((entry) => !entry.ok)).toBe(true);
  });

  it("renames colliding keys and applies namespaces", () => {
    expect(resolveKeyCollision("trip-planner", ["trip-planner"])).toBe("trip-planner-imported");
    const adapted = adaptStage(sampleSkill(), {
      ...DEFAULT_IMPORT_OPTIONS,
      existingKeys: ["trip-planner"],
      namespacePrefix: "acme",
    });
    expect(adapted.ok).toBe(true);
    if (adapted.ok) {
      expect(adapted.value.skill.key).toBe("acme-trip-planner");
      expect(adapted.value.skill.namespaces).toContain("acme");
      expect(adapted.value.changes.length).toBeGreaterThan(0);
    }
  });
});

function demo(id: string, target: string, typed: string): ReturnType<typeof demonstration> {
  return demonstration(
    id,
    "Open invoice and type client",
    [
      demoStep(0, "open", target, "", "loaded", 10, 0.25),
      demoStep(1, "type", "client field", typed, "typed", 20, 0.5),
    ],
    0,
    1000,
    ["desktop"],
    "success",
  );
}

describe("teach mode compilation", () => {
  it("flags inferred parameters and preconditions for confirmation", () => {
    const result: StageResult<CompiledSkill> = compileDemonstrations([
      demo("d1", "invoice 4021", "Alice"),
      demo("d2", "invoice 8890", "Bob"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const compiled = result.value;
    expect(compiled.compilerId).toBe("generic");
    expect(compiled.parameters.length).toBeGreaterThan(0);
    expect(compiled.parameters.some((parameter) => parameter.source === "varies-across-demos")).toBe(true);
    expect(compiled.confirmations.some((flag) => flag.kind === ConfirmationKind.Parameter)).toBe(true);
    expect(compiled.confirmations.some((flag) => flag.kind === ConfirmationKind.Precondition)).toBe(true);
    expect(compiled.confirmations.some((flag) => flag.kind === ConfirmationKind.Guard)).toBe(true);
  });

  it("records demonstrations, compiles them, and installs only under approval", () => {
    const mode = new TeachMode();
    const session = mode.beginSession("Invoice run", TeachModeKind.Live, 0);
    mode.setGoal(session.id, "Open invoice and type client", ["desktop"], 0);
    expect(mode.recordStep(session.id, { action: "open", target: "invoice 4021", observed: "loaded" })).not.toBeNull();
    expect(
      mode.recordStep(session.id, { action: "type", target: "client field", input: "Alice", observed: "typed" }),
    ).not.toBeNull();
    expect(mode.undoLastStep(session.id)).not.toBeNull();
    mode.recordStep(session.id, { action: "type", target: "client field", input: "Alice", observed: "typed" });
    expect(mode.finishDemonstration(session.id, "success", 1000)).not.toBeNull();

    const compiled = mode.compileSession(session.id, { now: 2000 });
    expect(compiled.ok).toBe(true);
    expect(mode.getSession(session.id)?.state).toBe(TeachSessionState.Compiled);
    if (!compiled.ok) return;

    const review = mode.reviewSession(session.id);
    expect(review.stepCount).toBe(2);
    expect(review.demonstrationCount).toBe(1);
    expect(review.needsConfirmation.length).toBeGreaterThan(0);

    const vet = vetSkill(compiled.value.draft);
    const pending = createTeachApproval({ skill: compiled.value.draft, vet, now: 2000 });
    const missing = mode.install(session.id, pending, 2000);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe(ImportErrorCode.ApprovalMissing);

    const decided = decideTeachApproval(pending, "approve", 2001);
    expect(decided.ok).toBe(true);
    if (!decided.ok) return;
    const installed = mode.install(session.id, decided.value, 2002);
    expect(installed.ok).toBe(true);
    expect(mode.getSession(session.id)?.state).toBe(TeachSessionState.Installed);
  });

  it("places an irreversible guard with a confirmation phrase", () => {
    const guarded = sampleSkill({
      safety: SafetyClass.Irreversible,
      steps: [normalizedStep(0, "Delete archive", "erase old files", "delete", "archive", SafetyClass.Irreversible)],
    });
    const build = compileDemonstrations([
      demonstration(
        "g1",
        "Delete the archive",
        [demoStep(0, "delete", "archive", "", "removed", 10, 2)],
        0,
        10,
        [],
        "success",
      ),
    ]);
    expect(build.ok).toBe(true);
    if (!build.ok) return;
    expect(build.value.guards.some((g) => g.kind === GuardKind.AskBeforeIrreversible)).toBe(true);
    expect(guarded.safety).toBe(SafetyClass.Irreversible);
  });
});
