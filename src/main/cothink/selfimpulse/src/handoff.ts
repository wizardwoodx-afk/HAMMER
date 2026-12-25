/**
 * Handoff capsules: the durable bridge between Home and SelfImpulse.
 *
 * A capsule is a signed-in-spirit summary of one piece of work: what happened,
 * which surface it belongs to, what SelfImpulse mode should open, and which
 * open questions remain. It is written atomically and can be inspected without
 * the originating database.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import {
  HandoffCapsuleSchema,
  workspaceId,
  type HandoffCapsule,
  type SurfaceId,
} from "@co-think/contracts";
import type { HandoffRepository } from "@co-think/storage";
import { mappingFor } from "./positions.js";

export interface CreateHandoffInput {
  readonly title: string;
  readonly summary: string;
  readonly surface?: SurfaceId;
  readonly runId?: string | null;
  readonly goalId?: string | null;
  readonly artifactIds?: readonly string[];
  readonly openQuestions?: readonly string[];
  readonly positions?: readonly string[];
  readonly now: string;
  readonly ttlDays?: number;
}

export interface HandoffServiceOptions {
  readonly repository: HandoffRepository;
  /** Directory SelfImpulse reads; created if missing. */
  readonly outputDir: string;
}

export class HandoffService {
  private readonly repository: HandoffRepository;
  private readonly outputDir: string;

  constructor(options: HandoffServiceOptions) {
    this.repository = options.repository;
    this.outputDir = options.outputDir;
  }

  directory(): string {
    return this.outputDir;
  }

  create(input: CreateHandoffInput): HandoffCapsule {
    const surface = input.surface ?? "conversation";
    const mapping = mappingFor(surface);
    const capsule: HandoffCapsule = {
      id: workspaceId("handoff"),
      createdAt: input.now,
      sourceApp: "co-think",
      runId: input.runId ?? null,
      title: input.title.trim().slice(0, 300) || "Home handoff",
      summary: input.summary.trim().slice(0, 8000),
      surface,
      selfimpulseMode: mapping.selfimpulseMode,
      positions: [...(input.positions ?? [mapping.focus])],
      artifactIds: [...(input.artifactIds ?? [])],
      openQuestions: [...(input.openQuestions ?? [])],
      goalId: input.goalId ?? null,
      expiresAt: new Date(Date.parse(input.now) + (input.ttlDays ?? 14) * 86_400_000).toISOString(),
    };
    if (capsule.summary.length === 0) {
      throw new Error("A handoff capsule needs a summary.");
    }
    this.repository.save(capsule);
    this.write(capsule);
    return capsule;
  }

  latest(): HandoffCapsule | null {
    return this.repository.latest();
  }

  list(limit = 30): readonly HandoffCapsule[] {
    return this.repository.list(limit);
  }

  /** Read a capsule that another process (or SelfImpulse) wrote. */
  read(filePath: string): HandoffCapsule {
    const stat = nodeFs.statSync(filePath);
    if (!stat.isFile() || stat.size > 2_000_000) {
      throw new Error("That handoff file is not readable.");
    }
    const parsed = HandoffCapsuleSchema.parse(JSON.parse(nodeFs.readFileSync(filePath, "utf8")));
    return parsed;
  }

  /** SelfImpulse → Home: import a capsule's intent as a new goal text. */
  goalFromCapsule(capsule: HandoffCapsule): string {
    const questions =
      capsule.openQuestions.length > 0 ? `\n\nOpen questions:\n- ${capsule.openQuestions.join("\n- ")}` : "";
    return `${capsule.title}\n\n${capsule.summary}${questions}`.slice(0, 20_000);
  }

  private write(capsule: HandoffCapsule): void {
    nodeFs.mkdirSync(this.outputDir, { recursive: true });
    const target = nodePath.join(this.outputDir, `${capsule.id}.json`);
    const temporary = `${target}.tmp`;
    nodeFs.writeFileSync(temporary, `${JSON.stringify(capsule, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    nodeFs.renameSync(temporary, target);
  }
}

/** Locate the shared handoff directory for a host app. */
export function handoffDirectory(appDataRoot: string): string {
  return nodePath.join(appDataRoot, "handoffs");
}
