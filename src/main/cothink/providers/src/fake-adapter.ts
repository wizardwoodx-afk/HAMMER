/**
 * The deterministic scripted adapter ("fake model") required by blueprint
 * Phase 2: fake model and fake tools first, so the engine is testable and
 * demoable without any network or credentials.
 *
 * Two modes:
 *  - heuristic: derive a small plan from the goal and workspace scopes, and
 *    propose straightforward read steps.
 *  - scripted: a queue of exact proposals per step (used by the testkit for
 *    precise, reproducible scenario tests).
 */

import {
  CoWorkError,
  extractJsonObject,
  type ActionInput,
  type ActionProposal,
  type ActionProposalResult,
  type ContextSummary,
  type ModelConfig,
  type ModelRequestMeta,
  type PlanGeneration,
  type PlanProposal,
  type PlanningInput,
  type ProviderAdapter,
  type ProviderCapabilityMatrix,
  type StreamChunk,
  type SummaryInput,
  DEFAULT_CAPABILITY_MATRIX,
  PlanGenerationSchema,
} from "@co-think/contracts";

export interface ScriptedProposal {
  readonly stepId: string;
  readonly proposal: ActionProposal;
}

export interface FakeAdapterOptions {
  readonly scriptedProposals?: readonly ScriptedProposal[];
  readonly scriptedPlan?: PlanGeneration;
  readonly scriptedSummaries?: readonly string[];
  readonly failAfterModelCalls?: number;
}

export class FakeAdapter implements ProviderAdapter {
  readonly id = "fake" as const;
  readonly capabilities: ProviderCapabilityMatrix = DEFAULT_CAPABILITY_MATRIX.fake;
  private readonly scriptedProposals: readonly ScriptedProposal[];
  private readonly scriptedPlan: PlanGeneration | null;
  private readonly summaryQueue: string[];
  private readonly failAfterModelCalls: number;
  private modelCallCount = 0;
  private proposalCursor = new Map<string, number>();
  private usageLog: { inputTokens: number; outputTokens: number }[] = [];

  constructor(options: FakeAdapterOptions = {}) {
    this.scriptedProposals = options.scriptedProposals ?? [];
    this.scriptedPlan = options.scriptedPlan ?? null;
    this.summaryQueue = [...(options.scriptedSummaries ?? [])];
    this.failAfterModelCalls = options.failAfterModelCalls ?? Number.MAX_SAFE_INTEGER;
  }

  modelCalls(): number {
    return this.modelCallCount;
  }

  usage(): readonly { inputTokens: number; outputTokens: number }[] {
    return this.usageLog;
  }

  async plan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): Promise<PlanProposal> {
    this.checkFailureBudget();
    this.modelCallCount += 1;
    const plan = this.scriptedPlan ?? this.heuristicPlan(input);
    const validated = PlanGenerationSchema.parse(plan);
    this.usageLog.push({ inputTokens: 500, outputTokens: 300 });
    return {
      plan: validated,
      rationaleSummary: `Deterministic plan: ${validated.steps.length} step(s) for goal "${input.goal.slice(0, 80)}"`,
      rawText: JSON.stringify(validated),
    };
  }

  async nextAction(input: ActionInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ActionProposalResult> {
    this.checkFailureBudget();
    this.modelCallCount += 1;
    const queued = this.scriptedProposals.filter((entry) => entry.stepId === input.stepId);
    if (queued.length > 0) {
      const index = this.proposalCursor.get(input.stepId) ?? 0;
      this.proposalCursor.set(input.stepId, index + 1);
      const chosen = queued[Math.min(index, queued.length - 1)]!;
      // Repeating the last scripted proposal for a step is intentional so a
      // step can end with `complete` on every subsequent call.
      this.usageLog.push({ inputTokens: 400, outputTokens: 120 });
      return { proposal: chosen.proposal, rawText: JSON.stringify(chosen.proposal) };
    }
    return { proposal: this.heuristicNextAction(input), rawText: null };
  }

  async summarize(input: SummaryInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ContextSummary> {
    this.checkFailureBudget();
    this.modelCallCount += 1;
    const scripted = this.summaryQueue.shift();
    if (scripted !== undefined) {
      return { text: scripted, preservedSourceIds: input.items.map((item) => item.id), tokenEstimate: 200 };
    }
    const sourceIds = input.items.map((item) => item.id).slice(0, 30);
    const text = [
      `Summary of ${input.items.length} context item(s) for goal: ${input.goal.slice(0, 120)}`,
      ...input.items.slice(0, 12).map((item) => `- [${item.trustClass}] ${item.text.slice(0, 160).replace(/\s+/gu, " ")}`),
    ].join("\n");
    return { text, preservedSourceIds: sourceIds, tokenEstimate: Math.ceil(text.length / 4) };
  }

  async *streamPlan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): AsyncIterable<StreamChunk> {
    const proposal = await this.plan(input, meta, config);
    const text = JSON.stringify(proposal.plan);
    const chunkSize = 64;
    for (let offset = 0; offset < text.length; offset += chunkSize) {
      yield { type: "text", text: text.slice(offset, offset + chunkSize) };
    }
    yield {
      type: "usage",
      report: {
        provider: "fake",
        model: config.model,
        purpose: meta.purpose,
        inputTokens: 500,
        outputTokens: 300,
        estimatedCostMicros: 0,
        isEstimate: true,
        durationMs: 1,
        rawReport: null,
      },
    };
    yield { type: "done" };
  }

  estimateCostMicros(model: string, inputTokens: number, outputTokens: number): number | null {
    return 0;
  }

  /** Deterministic plan: survey the workspace, draft one artifact. */
  private heuristicPlan(input: PlanningInput): PlanGeneration {
    const scopes = input.workspaceScopes.length > 0 ? input.workspaceScopes : ["/tmp/cothink-demo"];
    const goalWords = input.goal
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter((word) => word.length > 3)
      .slice(0, 4);
    return {
      goal: input.goal,
      assumptions: [`Workspace scope is ${scopes[0]}`, "All needed inputs are inside the granted folders"],
      questionsForUser: [],
      workspaceScopes: [...scopes],
      steps: [
        {
          id: "survey",
          title: "Survey the workspace",
          objective: `Find files relevant to: ${input.goal.slice(0, 160)}`,
          dependsOn: [],
          optional: false,
          allowedTools: ["fs.list", "fs.search"],
          expectedOutputs: ["A list of relevant files"],
          verification: ["At least one file listed or searched"],
          risk: "read",
        },
        {
          id: "read-sources",
          title: "Read the relevant sources",
          objective: "Read the files found during survey",
          dependsOn: ["survey"],
          optional: false,
          allowedTools: ["fs.read"],
          expectedOutputs: ["File contents with hashes"],
          verification: ["Each read returned a content hash"],
          risk: "read",
        },
        {
          id: "draft",
          title: "Draft the output",
          objective: `Produce the requested artifact for: ${input.goal.slice(0, 160)}`,
          dependsOn: ["read-sources"],
          optional: false,
          allowedTools: ["fs.create"],
          expectedOutputs: ["A draft file in the workspace"],
          verification: ["File exists and parses"],
          risk: "reversible-write",
        },
      ],
      completionCriteria: [`The draft artifact exists under ${scopes[0]} and the final summary cites the sources used${goalWords.length > 0 ? ` (topic: ${goalWords.join(", ")})` : ""}`],
      limits: {
        maxToolCalls: Math.min(input.budget.maxToolCalls, 30),
        maxWallTimeSeconds: Math.min(input.budget.maxWallTimeSeconds, 600),
        maxModelCalls: Math.min(input.budget.maxModelCalls, 25),
      },
    };
  }

  private heuristicNextAction(input: ActionInput): ActionProposal {
    const scopeRoot = input.workspaceScopes?.[0] ?? extractFirstPath(input.manifest) ?? "/tmp/cothink-demo";
    const toolId = input.allowedTools[0];
    if (toolId === "fs.list") {
      return {
        kind: "tool_call",
        toolId,
        args: { path: scopeRoot },
        rationale: "List the granted folder to find relevant files",
      };
    }
    if (toolId === "fs.search") {
      return {
        kind: "tool_call",
        toolId,
        args: { query: extractGoalKeywords(input.goal), root: scopeRoot },
        rationale: "Search granted files for goal keywords",
      };
    }
    if (toolId === "fs.read") {
      const candidate = extractReadablePath(input);
      return {
        kind: "tool_call",
        toolId,
        args: { path: candidate, maxLines: 400 },
        rationale: "Read the first relevant file",
      };
    }
    if (toolId === "fs.create") {
      const scope = scopeRoot;
      return {
        kind: "tool_call",
        toolId,
        args: {
          path: `${scope}/co-work-draft.md`,
          content: `# Draft\n\nGoal: ${input.goal}\n\nProduced by Co-work (fake adapter; replace content in scripted scenarios).\n`,
          overwrite: false,
        },
        rationale: "Create the draft artifact",
      };
    }
    return {
      kind: "complete",
      summary: "No further actions proposed by the heuristic adapter.",
      artifactIds: [],
      actionsNotTaken: ["No external writes were attempted."],
    };
  }

  private checkFailureBudget(): void {
    this.modelCallCount += 0;
    if (this.modelCallCount >= this.failAfterModelCalls) {
      throw new CoWorkError({
        code: "provider/overloaded",
        message: "fake adapter induced failure for testing",
        userSafeMessage: "The model provider is busy. Please retry shortly.",
      });
    }
  }
}

function extractFirstPath(manifest: { items: readonly { resourceId: string }[] }): string | null {
  for (const item of manifest.items) {
    if (item.resourceId.startsWith("fs:") || item.resourceId.startsWith("/")) {
      return item.resourceId.startsWith("fs:") ? item.resourceId.slice(3) : item.resourceId;
    }
  }
  return null;
}

function extractReadablePath(input: ActionInput): string {
  const fromManifest = extractFirstPath(input.manifest);
  if (fromManifest !== null && /\.[a-z0-9]{1,6}$/iu.test(fromManifest)) {
    return fromManifest;
  }
  // Scan recent list/search observations for a concrete file path
  // (deterministic; newest observation wins).
  for (const observation of [...input.recentObservations].reverse()) {
    const matches = [...observation.summary.matchAll(/"path":"([^"]+\.[A-Za-z0-9]{1,6})"/gu)];
    const first = matches[0];
    if (first !== undefined) {
      return first[1]!;
    }
  }
  return fromManifest !== null ? `${fromManifest}/input.md` : "/tmp/input.md";
}

function extractGoalKeywords(goal: string): string {
  const words = goal
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 3)
    .slice(0, 3);
  return words.join(" ") || "notes";
}

export { extractJsonObject };

