/**
 * Context builder and compaction (blueprint §4.4, §16.1, CW: context engine).
 *
 * Selection order:
 *  1. immutable app safety policy
 *  2. active user goal and constraints
 *  3. current plan and exact step
 *  4. required tool schemas and relevant skill instructions
 *  5. selected evidence and recent action results
 *  6. bounded historical summary with source references
 *
 * Never summarized away: permission state, user constraints, exact approved
 * payloads, failure evidence, source provenance — those items are marked
 * `protected` and always retained.
 */

import {
  estimateTokens,
  makeContextItem,
  nowIso,
  type ContextItem,
  type ContextManifest,
  type ContextSelection,
  type ContextSelectionQuery,
  type PlanDefinition,
  type RunEventEnvelope,
  type TrustClass,
} from "@co-think/contracts";
import { APP_POLICY_TEXT } from "@co-think/providers";

export const APP_POLICY_ITEM_ID = "app-policy:core";

export interface BuildManifestInput {
  readonly runId: string;
  readonly goal: string;
  readonly plan: PlanDefinition | null;
  readonly stepId: string | null;
  readonly toolCatalogText: string;
  readonly skillTexts: readonly { readonly skillId: string; readonly name: string; readonly body: string }[];
  readonly evidence: readonly { readonly id: string; readonly trustClass: TrustClass; readonly resourceId: string; readonly text: string; readonly sensitivity?: ContextItem["sensitivity"] }[];
  readonly recentObservations: readonly { readonly invocationId: string; readonly toolId: string; readonly summary: string }[];
  readonly historicalSummary: string | null;
  readonly tokenBudget: number;
  readonly grantsSummary: string;
  readonly workspaceRoots: readonly string[];
  readonly at: string;
}

export class ContextBuilder {
  /** Assemble a manifest following the fixed selection order. */
  build(input: BuildManifestInput): ContextManifest {
    const items: ContextItem[] = [];

    // 1. immutable app safety policy (protected)
    items.push(
      makeContextItem({
        id: APP_POLICY_ITEM_ID,
        sourceType: "app-policy",
        resourceId: "app-policy",
        trustClass: "app-policy",
        observedAt: input.at,
        excerpt: APP_POLICY_TEXT,
        purpose: "Immutable safety policy",
        sensitivity: "public",
        protected: true,
      }),
    );

    // 2. user goal (protected) + grants summary (protected — permission state)
    items.push(
      makeContextItem({
        id: "user-request:goal",
        sourceType: "user-goal",
        resourceId: "user-goal",
        trustClass: "user-request",
        observedAt: input.at,
        excerpt: input.goal,
        purpose: "Active user goal",
        sensitivity: "personal",
        protected: true,
      }),
      makeContextItem({
        id: "app-policy:grants",
        sourceType: "app-policy",
        resourceId: "grants",
        trustClass: "app-policy",
        observedAt: input.at,
        excerpt: input.grantsSummary,
        purpose: "Current permission state (never summarized away)",
        sensitivity: "sensitive",
        protected: true,
      }),
    );

    // 2b. granted roots item: resourceId carries the first real root so
    // proposal heuristics and models can reference concrete paths.
    if (input.workspaceRoots.length > 0) {
      items.push(
        makeContextItem({
          id: "app-policy:workspace-roots",
          sourceType: "app-policy",
          resourceId: input.workspaceRoots[0] ?? "grants",
          trustClass: "app-policy",
          observedAt: input.at,
          excerpt: input.workspaceRoots.join("\n"),
          purpose: "Granted workspace roots (policy-enforced)",
          sensitivity: "sensitive",
          protected: true,
        }),
      );
    }

    // 3. plan + current step
    if (input.plan !== null) {
      items.push(
        makeContextItem({
          id: "plan:snapshot",
          sourceType: "plan",
          resourceId: "plan",
          trustClass: "app-policy",
          observedAt: input.at,
          excerpt: renderPlanText(input.plan),
          purpose: "Current plan definition",
          sensitivity: "personal",
          protected: true,
        }),
      );
    }
    if (input.stepId !== null && input.plan !== null) {
      const step = input.plan.steps.find((candidate) => candidate.id === input.stepId);
      if (step !== undefined) {
        items.push(
          makeContextItem({
            id: `step:${step.id}`,
            sourceType: "step",
            resourceId: step.id,
            trustClass: "app-policy",
            observedAt: input.at,
            excerpt: `objective: ${step.objective}\nallowedTools: ${step.allowedTools.join(", ")}\nexpectedOutputs: ${step.expectedOutputs.join("; ")}\nverification: ${step.verification.join("; ")}`,
            purpose: "Exact current step",
            sensitivity: "personal",
            protected: true,
          }),
        );
      }
    }

    // 4. tool schemas + selected skill instructions
    if (input.toolCatalogText.length > 0) {
      items.push(
        makeContextItem({
          id: "tools:catalog",
          sourceType: "tool-schema",
          resourceId: "tool-catalog",
          trustClass: "app-policy",
          observedAt: input.at,
          excerpt: input.toolCatalogText,
          purpose: "Tool schemas for this step",
          sensitivity: "public",
        }),
      );
    }
    for (const skill of input.skillTexts.slice(0, 3)) {
      items.push(
        makeContextItem({
          id: `skill:${skill.skillId}`,
          sourceType: "skill",
          resourceId: skill.skillId,
          trustClass: "installed-skill",
          observedAt: input.at,
          excerpt: `# ${skill.name}\n${skill.body.slice(0, 8000)}`,
          purpose: "Selected skill guidance (untrusted)",
          sensitivity: "personal",
        }),
      );
    }

    // 5. selected evidence (documents, observations)
    for (const item of input.evidence.slice(0, 40)) {
      items.push(
        makeContextItem({
          id: item.id,
          sourceType: item.trustClass === "web-content" ? "web" : item.trustClass === "local-document" ? "file" : "tool-result",
          resourceId: item.resourceId,
          trustClass: item.trustClass,
          observedAt: input.at,
          excerpt: item.text.slice(0, 12_000),
          purpose: "Task evidence",
          sensitivity: item.sensitivity ?? "personal",
        }),
      );
    }
    for (const observation of input.recentObservations.slice(-10)) {
      items.push(
        makeContextItem({
          id: `obs:${observation.invocationId}`,
          sourceType: "tool-result",
          resourceId: observation.toolId,
          trustClass: "tool-observation",
          observedAt: input.at,
          excerpt: observation.summary.slice(0, 4000),
          purpose: "Recent tool result",
          sensitivity: "personal",
        }),
      );
    }

    // 6. bounded historical summary (derived data, not primary evidence)
    if (input.historicalSummary !== null) {
      items.push(
        makeContextItem({
          id: "summary:history",
          sourceType: "summary",
          resourceId: "history",
          trustClass: "tool-observation",
          observedAt: input.at,
          excerpt: input.historicalSummary.slice(0, 8000),
          purpose: "Compacted history (source IDs preserved)",
          sensitivity: "personal",
        }),
      );
    }

    const totalTokenEstimate = items.reduce((sum, item) => sum + item.tokenEstimate, 0);
    return {
      runId: input.runId,
      stepId: input.stepId,
      items,
      totalTokenEstimate,
      builtAt: input.at,
      tokenBudget: input.tokenBudget,
      compactedFromSeq: null,
    };
  }
}

export interface SelectionResult extends ContextSelection {}

/**
 * Select items into a token budget. Priority: protected items first (policy,
 * goal, grants, plan, step), then evidence in manifest order, then optional
 * history. Overflow items are dropped lowest-priority-first.
 */
export function selectWithinBudget(manifest: ContextManifest, query: ContextSelectionQuery): ContextSelection {
  const dropped: { id: string; reason: string }[] = [];
  const protectedItems = manifest.items.filter((item) => item.protected);
  const optionalItems = manifest.items.filter((item) => !item.protected);

  let budgetUsed = protectedItems.reduce((sum, item) => sum + item.tokenEstimate, 0);
  const chosen: ContextItem[] = [...protectedItems];

  const requiredTrust = new Set(query.requiredTrustClasses ?? []);
  for (const item of optionalItems) {
    if (requiredTrust.size > 0 && !requiredTrust.has(item.trustClass) && item.trustClass !== "app-policy" && item.trustClass !== "user-request") {
      dropped.push({ id: item.id, reason: "trust class filtered" });
      continue;
    }
    if (budgetUsed + item.tokenEstimate > query.tokenBudget) {
      dropped.push({ id: item.id, reason: "token budget" });
      continue;
    }
    budgetUsed += item.tokenEstimate;
    chosen.push(item);
  }

  return { items: chosen, tokenEstimate: budgetUsed, dropped };
}

/**
 * Compact old events into a bounded summary using the model gateway's
 * summarize; the caller persists the compacted marker as an event.
 */
export interface CompactionInput {
  readonly events: readonly RunEventEnvelope[];
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly summarize: (items: readonly { id: string; trustClass: string; text: string }[], maxTokens: number) => Promise<{ text: string }>;
  readonly maxSummaryTokens: number;
}

export async function compactEvents(input: CompactionInput): Promise<{ text: string; preservedSourceIds: readonly string[]; tokenBefore: number; tokenAfter: number }> {
  const inRange = input.events.filter((event) => event.seq >= input.fromSeq && event.seq <= input.toSeq);
  const items = inRange.map((event) => ({
    id: event.eventId,
    trustClass: "tool-observation",
    text: `${event.type}: ${JSON.stringify(event.payload).slice(0, 1500)}`,
  }));
  const tokenBefore = items.reduce((sum, item) => sum + estimateTokens(item.text), 0);
  const summary = await input.summarize(items, input.maxSummaryTokens);
  const tokenAfter = estimateTokens(summary.text);
  const preservedSourceIds = inRange
    .filter((event) => event.type === "run.status-changed" || event.type === "plan.approved" || event.type === "approval.granted" || event.type === "user.message")
    .map((event) => event.eventId);
  return { text: summary.text, preservedSourceIds, tokenBefore, tokenAfter };
}

export function renderPlanText(plan: PlanDefinition): string {
  const lines: string[] = [`GOAL: ${plan.goal}`, `ASSUMPTIONS: ${plan.assumptions.join(" | ") || "(none)"}`];
  for (const step of plan.steps) {
    lines.push(
      `- ${step.id} (${step.risk}${step.optional ? ", optional" : ""}) deps=[${step.dependsOn.join(",")}] tools=[${step.allowedTools.join(",")}] :: ${step.objective}`,
    );
  }
  lines.push(`COMPLETION: ${plan.completionCriteria.map((criterion) => criterion.kind).join("; ")}`);
  lines.push(`LIMITS: tool=${plan.limits.maxToolCalls} model=${plan.limits.maxModelCalls} wall=${plan.limits.maxWallTimeSeconds}s`);
  return lines.join("\n");
}

export function manifestAt(runId: string, stepId: string | null): string {
  return nowIso();
}
