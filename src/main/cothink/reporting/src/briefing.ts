/**
 * Briefing composer.
 *
 * A briefing is assembled from durable, already-authorized records only. It
 * never performs a new read of the user's disk and never calls a model. That
 * makes the Home surface fast, explainable, and safe to render on startup.
 */

import {
  workspaceId,
  type Briefing,
  type BriefingItem,
  type BriefingSection,
  type Commitment,
  type Goal,
  type Opportunity,
  type RunRecord,
} from "@co-think/contracts";
import type {
  BriefingRepository,
  CommitmentRepository,
  GoalRepository,
  OpportunityRepository,
  RunRepository,
} from "@co-think/storage";

export interface BriefingComposerOptions {
  readonly goals: GoalRepository;
  readonly opportunities: OpportunityRepository;
  readonly commitments: CommitmentRepository;
  readonly runs: RunRepository;
  readonly briefings: BriefingRepository;
}

export class BriefingComposer {
  private readonly deps: BriefingComposerOptions;

  constructor(deps: BriefingComposerOptions) {
    this.deps = deps;
  }

  generate(now: string, kind: Briefing["kind"] = "daily"): Briefing {
    const windowStart = new Date(Date.parse(now) - 24 * 3_600_000).toISOString();
    const goals = this.deps.goals.list("active");
    const commitments = this.deps.commitments.list("open");
    const opportunities = this.deps.opportunities.list("new");
    const runs = this.deps.runs.list(50, false);

    const sections: BriefingSection[] = [
      this.focusSection(goals),
      this.commitmentsSection(commitments, now),
      this.opportunitiesSection(opportunities),
      this.workSection(runs, windowStart),
    ].filter((section) => section.items.length > 0);

    const headline = this.headline(goals.length, commitments.length, opportunities.length);

    const briefing: Briefing = {
      id: workspaceId("brief"),
      kind,
      headline,
      generatedAt: now,
      windowStart,
      windowEnd: now,
      sections,
      sourceRefs: [
        {
          kind: "user",
          id: "goals",
          label: `${goals.length} active goals`,
          uri: null,
          observedAt: now,
        },
        ...opportunities.slice(0, 10).flatMap((opportunity) => opportunity.sourceRefs),
      ],
    };
    this.deps.briefings.save(briefing);
    return briefing;
  }

  latest(): Briefing | null {
    return this.deps.briefings.latest();
  }

  private focusSection(goals: readonly Goal[]): BriefingSection {
    const items: BriefingItem[] = goals
      .slice()
      .sort((a, b) => b.priority - a.priority || compareNullable(a.deadline, b.deadline))
      .slice(0, 4)
      .map((goal) => ({
        id: goal.id,
        text: goal.title,
        detail:
          goal.deadline === null
            ? `${goal.progress}% complete`
            : `${goal.progress}% complete · due ${shortDate(goal.deadline)}`,
        refKind: "goal" as const,
        refId: goal.id,
        tone: goal.priority >= 4 ? ("signal" as const) : ("neutral" as const),
        dueAt: goal.deadline,
      }));
    return { id: "focus", title: "Today's focus", summary: "The goals that most deserve your attention.", items };
  }

  private commitmentsSection(commitments: readonly Commitment[], now: string): BriefingSection {
    const horizon = Date.parse(now) + 7 * 86_400_000;
    const due = commitments
      .filter((commitment) => Date.parse(commitment.dueAt) <= horizon)
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      .slice(0, 6);
    const items: BriefingItem[] = due.map((commitment) => ({
      id: commitment.id,
      text: commitment.title,
      detail: `Due ${shortDate(commitment.dueAt)}`,
      refKind: "commitment" as const,
      refId: commitment.id,
      tone: Date.parse(commitment.dueAt) < Date.parse(now) ? ("danger" as const) : ("verify" as const),
      dueAt: commitment.dueAt,
    }));
    return { id: "commitments", title: "Commitments", summary: "Promises due in the next seven days.", items };
  }

  private opportunitiesSection(opportunities: readonly Opportunity[]): BriefingSection {
    const items: BriefingItem[] = opportunities
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((opportunity) => ({
        id: opportunity.id,
        text: opportunity.title,
        detail: opportunity.nextStep,
        refKind: "opportunity" as const,
        refId: opportunity.id,
        tone: "signal" as const,
        dueAt: opportunity.expiresAt,
      }));
    return { id: "opportunities", title: "Worth a look", summary: "Sourced suggestions that passed the relevance gate.", items };
  }

  private workSection(runs: readonly RunRecord[], windowStart: string): BriefingSection {
    const recent = runs.filter(
      (run) =>
        run.updatedAt >= windowStart &&
        run.status !== "created" &&
        run.status !== "cancelled" &&
        run.status !== "failed",
    );
    const items: BriefingItem[] = recent.slice(0, 4).map((run) => ({
      id: run.id,
      text: run.title,
      detail: `${run.status.replace(/-/gu, " ")} · updated ${shortDate(run.updatedAt)}`,
      refKind: "run" as const,
      refId: run.id,
      tone: run.status === "completed" ? ("done" as const) : ("work" as const),
      dueAt: null,
    }));
    return { id: "work", title: "Work in flight", summary: "Runs touched in the last day.", items };
  }

  private headline(goals: number, commitments: number, opportunities: number): string {
    if (goals + commitments + opportunities === 0) {
      return "A clear desk. Nothing needs you yet.";
    }
    const parts: string[] = [];
    if (commitments > 0) parts.push(`${commitments} open commitment${commitments === 1 ? "" : "s"}`);
    if (opportunities > 0) parts.push(`${opportunities} new suggestion${opportunities === 1 ? "" : "s"}`);
    if (goals > 0) parts.push(`${goals} active goal${goals === 1 ? "" : "s"}`);
    return parts.join(" · ");
  }
}

function shortDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return iso;
  }
  return new Date(parsed).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function compareNullable(a: string | null, b: string | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b);
}
