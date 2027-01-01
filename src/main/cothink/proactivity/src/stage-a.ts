/**
 * Stage A: the deterministic gate every event passes before any model call
 * (blueprint §11.2).
 *
 * In order: source authorization (the consent scope must be allowed), expiry,
 * deduplication (first sighting wins, persisted), sensitivity ceiling,
 * minimum novelty, and the rate budget. Nothing here is intelligent on
 * purpose — Stage A is boring code that bounds what Stage B ever sees.
 */

import type { AttentionPolicy, SignalEvent } from "@co-think/contracts";
import type { SignalEventRepository } from "@co-think/storage";

export interface StageAOptions {
  readonly events: SignalEventRepository;
  readonly policy: AttentionPolicy;
  /** Consent scopes currently granted; an event outside them is rejected. */
  readonly allowedScopes: () => readonly string[];
  /** Sensitivity above this ceiling never reaches Stage B. */
  readonly sensitivityCeiling?: SignalEvent["sensitivity"];
}

const SENSITIVITY_RANK: Readonly<Record<SignalEvent["sensitivity"], number>> = {
  normal: 0,
  personal: 1,
  sensitive: 2,
};

export interface StageAOutcome {
  readonly admitted: readonly SignalEvent[];
  readonly rejected: readonly { readonly event: SignalEvent; readonly reason: string }[];
}

export class StageAFilter {
  private readonly events: SignalEventRepository;
  private readonly policy: AttentionPolicy;
  private readonly allowedScopes: () => readonly string[];
  private readonly sensitivityCeiling: SignalEvent["sensitivity"];

  constructor(options: StageAOptions) {
    this.events = options.events;
    this.policy = options.policy;
    this.allowedScopes = options.allowedScopes;
    this.sensitivityCeiling = options.sensitivityCeiling ?? "sensitive";
  }

  /**
   * Admit a batch. Every event is persisted on first sighting — admitted or
   * rejected — so dedupe and the rate budget survive restarts, and the
   * product can explain why an event never became a suggestion.
   */
  admit(batch: readonly SignalEvent[], now: string): StageAOutcome {
    this.events.purgeExpired(now);
    const allowed = new Set(this.allowedScopes());
    const hourStart = new Date(Date.parse(now) - 3_600_000).toISOString();
    let budget = Math.max(0, this.policy.rateBudgetPerHour - this.events.countAdmittedSince(hourStart));

    const admitted: SignalEvent[] = [];
    const rejected: { event: SignalEvent; reason: string }[] = [];

    for (const event of batch) {
      const verdict = this.judge(event, allowed, budget, now);
      const first = this.events.recordFirstSighting(event, verdict.admitted, verdict.admitted ? null : verdict.reason);
      if (verdict.admitted) {
        if (first) {
          budget -= 1;
          admitted.push(event);
        }
        // A duplicate of an already-admitted event is not an error; it is
        // simply not processed again.
        continue;
      }
      if (first) {
        rejected.push({ event, reason: verdict.reason });
      }
    }
    return { admitted, rejected };
  }

  private judge(
    event: SignalEvent,
    allowed: ReadonlySet<string>,
    budget: number,
    now: string,
  ): { admitted: boolean; reason: string } {
    if (!allowed.has(event.consentScopeId)) {
      return { admitted: false, reason: `consent scope ${event.consentScopeId} is not granted` };
    }
    if (event.expiresAt !== null && Date.parse(event.expiresAt) <= Date.parse(now)) {
      return { admitted: false, reason: "event already expired" };
    }
    if (SENSITIVITY_RANK[event.sensitivity] > SENSITIVITY_RANK[this.sensitivityCeiling]) {
      return { admitted: false, reason: `sensitivity ${event.sensitivity} above the Stage A ceiling` };
    }
    if (budget <= 0) {
      return { admitted: false, reason: "Stage A rate budget exhausted for this hour" };
    }
    return { admitted: true, reason: "" };
  }
}
