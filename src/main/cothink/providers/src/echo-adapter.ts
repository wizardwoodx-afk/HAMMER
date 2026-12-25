/**
 * Local echo adapter: a deterministic no-network provider for offline use
 * and tests. Distinct from the fake adapter: echo reflects structured
 * fixtures mapped from the prompt (goal keywords → canned plans/actions),
 * with an explicit offline marker in every output.
 */

import {
  extractJsonObject,
  PlanGenerationSchema,
  type ActionInput,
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
  ActionProposalSchema,
  type ActionProposal,
} from "@co-think/contracts";

export interface EchoFixture {
  readonly matchGoalIncludes: string;
  readonly plan: PlanGeneration;
  readonly proposals?: readonly { readonly stepId: string; readonly proposal: ActionProposal }[];
}

export interface EchoAdapterOptions {
  readonly fixtures?: readonly EchoFixture[];
}

export class LocalEchoAdapter implements ProviderAdapter {
  readonly id = "openai-compatible" as const;
  readonly capabilities: ProviderCapabilityMatrix = DEFAULT_CAPABILITY_MATRIX["openai-compatible"];
  private readonly fixtures: readonly EchoFixture[];
  private calls = 0;

  constructor(options: EchoAdapterOptions = {}) {
    this.fixtures = options.fixtures ?? [];
  }

  callCount(): number {
    return this.calls;
  }

  async plan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): Promise<PlanProposal> {
    this.calls += 1;
    void meta;
    void config;
    const fixture = this.fixtureFor(input.goal);
    if (fixture !== null) {
      return {
        plan: PlanGenerationSchema.parse(fixture.plan),
        rationaleSummary: `offline echo fixture: ${fixture.matchGoalIncludes}`,
        rawText: `[offline-echo] ${JSON.stringify(fixture.plan)}`,
      };
    }
    const plan = this.defaultPlan(input);
    return {
      plan: PlanGenerationSchema.parse(plan),
      rationaleSummary: "offline echo: survey → read → draft",
      rawText: `[offline-echo] ${JSON.stringify(plan)}`,
    };
  }

  async nextAction(input: ActionInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ActionProposalResult> {
    this.calls += 1;
    void meta;
    void config;
    const fixture = this.fixtures.find((entry) => entry.proposals?.some((proposal) => proposal.stepId === input.stepId));
    const scripted = fixture?.proposals?.find((proposal) => proposal.stepId === input.stepId);
    if (scripted !== undefined) {
      return { proposal: ActionProposalSchema.parse(scripted.proposal), rawText: `[offline-echo] ${JSON.stringify(scripted.proposal)}` };
    }
    const proposal = this.heuristicProposal(input);
    return { proposal, rawText: `[offline-echo] ${JSON.stringify(proposal)}` };
  }

  async summarize(input: SummaryInput, meta: ModelRequestMeta, config: ModelConfig): Promise<ContextSummary> {
    this.calls += 1;
    void meta;
    void config;
    const text = [
      `[offline-echo summary] goal: ${input.goal.slice(0, 120)}`,
      ...input.items.slice(0, 10).map((item) => `- [${item.trustClass}] ${item.text.slice(0, 140).replace(/\s+/gu, " ")}`),
    ].join("\n");
    return { text, preservedSourceIds: input.items.map((item) => item.id), tokenEstimate: Math.ceil(text.length / 4) };
  }

  async *streamPlan(input: PlanningInput, meta: ModelRequestMeta, config: ModelConfig): AsyncIterable<StreamChunk> {
    const proposal = await this.plan(input, meta, config);
    const text = JSON.stringify(proposal.plan);
    for (let offset = 0; offset < text.length; offset += 96) {
      yield { type: "text", text: text.slice(offset, offset + 96) };
    }
    yield {
      type: "usage",
      report: {
        provider: "openai-compatible",
        model: config.model,
        purpose: meta.purpose,
        inputTokens: 320,
        outputTokens: 240,
        estimatedCostMicros: 0,
        isEstimate: true,
        durationMs: 0,
        rawReport: null,
      },
    };
    yield { type: "done" };
  }

  estimateCostMicros(model: string, inputTokens: number, outputTokens: number): number | null {
    void model;
    void inputTokens;
    void outputTokens;
    return 0;
  }

  private fixtureFor(goal: string): EchoFixture | null {
    const lowered = goal.toLowerCase();
    for (const fixture of this.fixtures) {
      if (lowered.includes(fixture.matchGoalIncludes.toLowerCase())) {
        return fixture;
      }
    }
    return null;
  }

  private defaultPlan(input: PlanningInput): PlanGeneration {
    const scopes = input.workspaceScopes.length > 0 ? input.workspaceScopes : ["/tmp"];
    return {
      goal: input.goal,
      assumptions: ["Offline echo mode; no network calls will occur."],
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
          id: "draft",
          title: "Draft the output",
          objective: "Produce the requested artifact",
          dependsOn: ["survey"],
          optional: false,
          allowedTools: ["fs.create"],
          expectedOutputs: ["A draft file in the workspace"],
          verification: ["File exists and parses"],
          risk: "reversible-write",
        },
      ],
      completionCriteria: ["The draft artifact exists in the granted workspace"],
      limits: {
        maxToolCalls: Math.min(input.budget.maxToolCalls, 20),
        maxWallTimeSeconds: Math.min(input.budget.maxWallTimeSeconds, 300),
        maxModelCalls: Math.min(input.budget.maxModelCalls, 15),
      },
    };
  }

  private heuristicProposal(input: ActionInput): ActionProposal {
    const toolId = input.allowedTools[0];
    if (toolId === "fs.list") {
      const root = this.rootOf(input);
      return { kind: "tool_call", toolId, args: { path: root }, rationale: "List the granted folder (offline echo)" };
    }
    if (toolId === "fs.search") {
      const root = this.rootOf(input);
      const keywords = input.goal.toLowerCase().split(/[^a-z0-9]+/u).filter((word) => word.length > 3).slice(0, 3).join(" ") || "notes";
      return { kind: "tool_call", toolId, args: { query: keywords, root }, rationale: "Search for goal keywords (offline echo)" };
    }
    if (toolId === "fs.read") {
      const candidate = this.fileLikePath(input);
      return { kind: "tool_call", toolId, args: { path: candidate, maxLines: 300 }, rationale: "Read the first relevant file (offline echo)" };
    }
    if (toolId === "fs.create") {
      const root = this.rootOf(input);
      return {
        kind: "tool_call",
        toolId,
        args: {
          path: `${root}/co-work-draft.md`,
          content: `# Draft (offline)\n\nGoal: ${input.goal}\n\nGenerated by the local echo adapter without network access.\n`,
          overwrite: false,
        },
        rationale: "Create the draft artifact (offline echo)",
      };
    }
    return {
      kind: "complete",
      summary: "Offline echo adapter has no further actions.",
      artifactIds: [],
      actionsNotTaken: [],
    };
  }

  private rootOf(input: ActionInput): string {
    for (const item of input.manifest.items) {
      if (item.resourceId.startsWith("/")) {
        return item.resourceId;
      }
    }
    return "/tmp";
  }

  private fileLikePath(input: ActionInput): string {
    for (const observation of [...input.recentObservations].reverse()) {
      const match = /"path":"([^"]+\.[A-Za-z0-9]{1,6})"/u.exec(observation.summary);
      if (match !== null) {
        return match[1]!;
      }
    }
    for (const item of input.manifest.items) {
      if (item.resourceId.startsWith("/") && /\.[a-z0-9]{1,6}$/iu.test(item.resourceId)) {
        return item.resourceId;
      }
    }
    return `${this.rootOf(input)}/input.md`;
  }
}

export { extractJsonObject };
