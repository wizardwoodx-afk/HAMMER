/**
 * Playbook version lifecycle (blueprint U5).
 *
 * Repeated, verified workflows become proposed reusable playbooks; the user
 * reviews any saved playbook; failed runs generate candidate improvements,
 * never automatic changes. The rules this module enforces:
 *
 * - only reviewed versions become active;
 * - a version that introduces tools its predecessor never used requires
 *   fresh authorization (flagged, and the review surface shows it);
 * - a playbook cannot certify its own safety — the reviewer is the user,
 *   and a review is bound to the version's manifest hash;
 * - regression fixtures must accompany a promoted version;
 * - older versions remain identifiable for audit.
 */

import { workspaceId, type PlaybookFixture, type PlaybookVersion, type PlaybookVersionDefinition } from "@co-think/contracts";
import type {
  PlaybookImprovementRepository,
  PlaybookReviewRepository,
  PlaybookVersionRepository,
} from "@co-think/storage";

export interface LifecycleOptions {
  readonly versions: PlaybookVersionRepository;
  readonly reviews: PlaybookReviewRepository;
  readonly improvements: PlaybookImprovementRepository;
}

export interface ProposeInput {
  readonly playbookId: string;
  readonly definition: PlaybookVersionDefinition;
  readonly fixtures?: readonly PlaybookFixture[];
  readonly now: string;
}

export interface ReviewInput {
  readonly versionId: string;
  readonly decision: "approve" | "reject";
  readonly reviewer: string;
  readonly note?: string;
  readonly now: string;
}

export interface CapabilityDiff {
  readonly addedTools: readonly string[];
  readonly removedTools: readonly string[];
  readonly requiresFreshAuthorization: boolean;
}

/** FNV-1a over a stable serialization of the definition. */
export function manifestHash(definition: PlaybookVersionDefinition): string {
  const canonical = stableStringify(definition);
  let value = 2166136261;
  for (let index = 0; index < canonical.length; index += 1) {
    value ^= canonical.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return (value >>> 0).toString(16).padStart(8, "0") + (canonical.length.toString(16).padStart(6, "0"));
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function toolsOf(definition: PlaybookVersionDefinition): Set<string> {
  const tools = new Set<string>();
  for (const step of definition.steps) {
    for (const tool of step.allowedTools) tools.add(tool);
  }
  return tools;
}

export class PlaybookLifecycle {
  private readonly versions: PlaybookVersionRepository;
  private readonly reviews: PlaybookReviewRepository;
  private readonly improvements: PlaybookImprovementRepository;

  constructor(options: LifecycleOptions) {
    this.versions = options.versions;
    this.reviews = options.reviews;
    this.improvements = options.improvements;
  }

  /** Propose a new version of a playbook. It starts as a draft, never active. */
  propose(input: ProposeInput): PlaybookVersion {
    const previous = this.versions.activeFor(input.playbookId);
    const versionNumber = this.versions.nextVersionNumber(input.playbookId);
    const diff = previous === null ? null : this.capabilityDiff(previous.definition, input.definition);
    const version: PlaybookVersion = {
      id: workspaceId("pbv"),
      playbookId: input.playbookId,
      version: versionNumber,
      status: "proposed",
      definition: input.definition,
      manifestHash: manifestHash(input.definition),
      fixtures: [...(input.fixtures ?? [])],
      reviewedBy: null,
      reviewedAt: null,
      requiresFreshAuthorization: diff?.requiresFreshAuthorization ?? false,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.versions.add(version);
    return version;
  }

  /** Which tools a candidate adds or removes relative to a baseline. */
  capabilityDiff(baseline: PlaybookVersionDefinition, candidate: PlaybookVersionDefinition): CapabilityDiff {
    const before = toolsOf(baseline);
    const after = toolsOf(candidate);
    const addedTools = [...after].filter((tool) => !before.has(tool)).sort();
    const removedTools = [...before].filter((tool) => !after.has(tool)).sort();
    return { addedTools, removedTools, requiresFreshAuthorization: addedTools.length > 0 };
  }

  addFixtures(versionId: string, fixtures: readonly PlaybookFixture[], now: string): PlaybookVersion | null {
    const version = this.versions.get(versionId);
    if (version === null || version.status === "active" || version.status === "retired") {
      return null;
    }
    const merged = [...version.fixtures, ...fixtures].slice(0, 50);
    this.versions.addFixtures(versionId, merged, now);
    return this.versions.get(versionId);
  }

  /**
   * A user review decision. Approval promotes the version to active and
   * retires the previous active one. Approval is refused when the version
   * has no regression fixtures — a promoted version must come with them.
   */
  review(input: ReviewInput): { version: PlaybookVersion | null; error: string | null } {
    const version = this.versions.get(input.versionId);
    if (version === null) {
      return { version: null, error: `unknown playbook version: ${input.versionId}` };
    }
    if (this.reviews.hasDecision(version.id)) {
      return { version: null, error: "this version has already been reviewed" };
    }
    if (input.reviewer.trim().length === 0 || input.reviewer.toLowerCase() === "playbook" || input.reviewer.toLowerCase() === "agent") {
      // A playbook cannot certify its own safety.
      return { version: null, error: "the reviewer must be the user, not the playbook or the agent" };
    }
    if (input.decision === "approve" && version.status !== "proposed") {
      return { version: null, error: `only a proposed version can be approved (status: ${version.status})` };
    }
    if (input.decision === "approve" && version.fixtures.length === 0) {
      // Refuse before recording: a blocked approval must not consume the
      // review, so adding fixtures later unblocks the same version.
      return { version: null, error: "a promoted version needs at least one regression fixture" };
    }

    this.reviews.add({
      id: workspaceId("pbr"),
      playbookId: version.playbookId,
      versionId: version.id,
      version: version.version,
      manifestHash: version.manifestHash,
      decision: input.decision,
      reviewer: input.reviewer.trim().slice(0, 200),
      note: (input.note ?? "").slice(0, 2000),
      at: input.now,
    });

    if (input.decision === "reject") {
      this.versions.setStatus(version.id, "retired", input.now, input.reviewer.trim().slice(0, 200));
      return { version: this.versions.get(version.id), error: null };
    }

    const previous = this.versions.activeFor(version.playbookId);
    if (previous !== null && previous.id !== version.id) {
      this.versions.setStatus(previous.id, "retired", input.now);
    }
    this.versions.setStatus(version.id, "active", input.now, input.reviewer.trim().slice(0, 200));
    return { version: this.versions.get(version.id), error: null };
  }

  /** The version a run will compile against; null until a first review. */
  activeVersion(playbookId: string): PlaybookVersion | null {
    return this.versions.activeFor(playbookId);
  }

  /** Full version history, newest first, for the audit surface. */
  history(playbookId: string): readonly PlaybookVersion[] {
    return this.versions.forPlaybook(playbookId);
  }

  reviewsFor(versionId: string) {
    return this.reviews.forVersion(versionId);
  }

  /**
   * Record a candidate improvement from a failed run. It is stored open;
   * accepting it only proposes a new version for review — nothing activates
   * automatically, and no policy or code changes on its own.
   */
  recordImprovement(input: {
    playbookId: string;
    basedOnVersionId: string;
    runId?: string | null;
    failureSummary: string;
    proposedChange: string;
    now: string;
  }): string {
    const base = this.versions.get(input.basedOnVersionId);
    if (base === null) {
      throw new Error(`unknown playbook version: ${input.basedOnVersionId}`);
    }
    const id = workspaceId("pbi");
    this.improvements.add({
      id,
      playbookId: input.playbookId,
      basedOnVersionId: input.basedOnVersionId,
      runId: input.runId ?? null,
      failureSummary: input.failureSummary.slice(0, 4000),
      proposedChange: input.proposedChange.slice(0, 4000),
      status: "open",
      createdAt: input.now,
      decidedAt: null,
    });
    return id;
  }

  openImprovements(limit = 50) {
    return this.improvements.open(limit);
  }

  improvementsFor(playbookId: string) {
    return this.improvements.forPlaybook(playbookId);
  }

  /**
   * Decide an improvement. Accepting marks it accepted and — if the caller
   * supplies a concrete definition — proposes the next version for review.
   * It never activates anything.
   */
  decideImprovement(input: {
    improvementId: string;
    decision: "accept" | "reject";
    now: string;
    proposedDefinition?: PlaybookVersionDefinition;
    fixtures?: readonly PlaybookFixture[];
  }): { improvement: string; proposedVersion: PlaybookVersion | null } {
    const improvement = this.improvements.get(input.improvementId);
    if (improvement === null) {
      throw new Error(`unknown improvement: ${input.improvementId}`);
    }
    if (improvement.status !== "open") {
      throw new Error("this improvement has already been decided");
    }
    this.improvements.setStatus(input.improvementId, input.decision === "accept" ? "accepted" : "rejected", input.now);
    if (input.decision !== "accept" || input.proposedDefinition === undefined) {
      return { improvement: input.improvementId, proposedVersion: null };
    }
    const version = this.propose({
      playbookId: improvement.playbookId,
      definition: input.proposedDefinition,
      fixtures: input.fixtures ?? [],
      now: input.now,
    });
    return { improvement: input.improvementId, proposedVersion: version };
  }
}
