/**
 * Workforce contracts: multi-actor coordination primitives that stay
 * within the single-agent model (blueprint §1 "one agent, bounded
 * autonomy"). These describe OBSERVERS and delegates — deterministic
 * services and human reviewers attached to a run — never autonomous
 * sub-agents with their own permission grants.
 */

import { z } from "zod/v3";

export const OBSERVER_KINDS = [
  "progress-mirror",    // mirrors step transitions to an output channel
  "budget-alarm",       // fires at budget thresholds
  "artifact-watcher",   // reacts to artifact registration
  "approval-notifier",  // surfaces approval requests externally
  "log-tail",           // streams events to a sink
] as const;
export type ObserverKind = (typeof OBSERVER_KINDS)[number];

export const ObserverSpecSchema = z
  .object({
    id: z.string().min(1).max(120),
    kind: z.enum(OBSERVER_KINDS),
    runId: z.string().min(1).nullable(),
    events: z.array(z.string().min(1)).max(50).default([]),
    throttleMs: z.number().int().min(0).max(3600_000).default(0),
    enabled: z.boolean().default(true),
    config: z.record(z.union([z.string(), z.number(), z.boolean()])).default({}),
  })
  .strict();
export type ObserverSpec = z.infer<typeof ObserverSpecSchema>;

export interface ObserverContext {
  readonly runId: string | null;
  readonly event: { readonly type: string; readonly payload: unknown };
  readonly at: string;
}

export type ObserverAction =
  | { readonly kind: "ignore" }
  | { readonly kind: "notify"; readonly message: string; readonly urgency: "low" | "normal" | "high" }
  | { readonly kind: "throttled"; readonly retryAfterMs: number };

export interface RunObserver {
  readonly spec: ObserverSpec;
  observe(input: ObserverContext): ObserverAction;
}

/** Observer host: registers specs, applies throttling, dispatches. */
export class ObserverHost {
  private readonly observers = new Map<string, RunObserver>();
  private readonly lastFired = new Map<string, number>();

  register(observer: RunObserver): void {
    this.observers.set(observer.spec.id, observer);
  }

  unregister(id: string): void {
    this.observers.delete(id);
    this.lastFired.delete(id);
  }

  dispatch(input: ObserverContext): readonly { readonly observerId: string; readonly action: ObserverAction }[] {
    const out: { observerId: string; action: ObserverAction }[] = [];
    for (const observer of this.observers.values()) {
      if (!observer.spec.enabled) {
        continue;
      }
      if (observer.spec.runId !== null && observer.spec.runId !== input.runId) {
        continue;
      }
      if (observer.spec.events.length > 0 && !observer.spec.events.includes(input.event.type)) {
        continue;
      }
      const throttle = observer.spec.throttleMs;
      if (throttle > 0) {
        const last = this.lastFired.get(observer.spec.id) ?? 0;
        const now = Date.parse(input.at);
        if (now - last < throttle) {
          out.push({ observerId: observer.spec.id, action: { kind: "throttled", retryAfterMs: throttle - (now - last) } });
          continue;
        }
        this.lastFired.set(observer.spec.id, now);
      }
      out.push({ observerId: observer.spec.id, action: observer.observe(input) });
    }
    return out;
  }

  list(): readonly ObserverSpec[] {
    return [...this.observers.values()].map((observer) => observer.spec);
  }
}

/* ------------------------------------------------------------------ *
 * Human review delegation: explicit, scoped, time-boxed.
 * ------------------------------------------------------------------ */

export const REVIEW_SCOPES = ["plan", "artifact", "completion", "risk-exception"] as const;
export type ReviewScope = (typeof REVIEW_SCOPES)[number];

export const ReviewRequestSchema = z
  .object({
    id: z.string().min(1).max(120),
    runId: z.string().min(1),
    scope: z.enum(REVIEW_SCOPES),
    subjectId: z.string().min(1).max(200),
    prompt: z.string().min(1).max(4000),
    options: z.array(z.string().min(1).max(200)).min(2).max(6),
    deadline: z.string().min(1),
    createdAt: z.string().min(1),
    decidedAt: z.string().min(1).nullable(),
    decision: z.string().max(200).nullable(),
    note: z.string().max(2000).nullable(),
  })
  .strict();
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;

export interface ReviewDecisionInput {
  readonly reviewId: string;
  readonly decision: string;
  readonly note?: string;
}

export class ReviewLedger {
  private readonly requests = new Map<string, ReviewRequest>();

  request(input: Omit<ReviewRequest, "decidedAt" | "decision" | "note">): ReviewRequest {
    const record: ReviewRequest = { ...input, decidedAt: null, decision: null, note: null };
    this.requests.set(record.id, record);
    return record;
  }

  decide(input: ReviewDecisionInput, at: string): ReviewRequest {
    const record = this.requests.get(input.reviewId);
    if (record === undefined) {
      throw new Error(`unknown review ${input.reviewId.slice(0, 12)}`);
    }
    if (record.decidedAt !== null) {
      throw new Error("review already decided");
    }
    if (!record.options.includes(input.decision)) {
      throw new Error("decision not among offered options");
    }
    if (Date.parse(at) > Date.parse(record.deadline)) {
      throw new Error("review deadline passed");
    }
    const updated: ReviewRequest = { ...record, decidedAt: at, decision: input.decision, note: input.note ?? null };
    this.requests.set(record.id, updated);
    return updated;
  }

  open(runId: string | null): readonly ReviewRequest[] {
    return [...this.requests.values()].filter(
      (request) => request.decidedAt === null && (runId === null || request.runId === runId),
    );
  }

  expired(now: string): readonly ReviewRequest[] {
    return [...this.requests.values()].filter((request) => request.decidedAt === null && Date.parse(request.deadline) < Date.parse(now));
  }
}

/* ------------------------------------------------------------------ *
 * Run composition metadata: which services participated in a run.
 * ------------------------------------------------------------------ */

export interface RunParticipant {
  readonly kind: "engine" | "policy" | "provider" | "tool" | "observer" | "reviewer" | "scheduler";
  readonly id: string;
  readonly version: string | null;
  readonly roles: readonly string[];
}

export interface RunComposition {
  readonly runId: string;
  readonly participants: readonly RunParticipant[];
  readonly recordedAt: string;
}

export function engineComposition(runId: string, extras: readonly RunParticipant[] = []): RunComposition {
  const participants: RunParticipant[] = [
    { kind: "engine", id: "co-think-core", version: "0.1.0", roles: ["coordinator", "scheduler", "verifier"] },
    { kind: "policy", id: "policy-engine", version: "3", roles: ["authorization", "approval-binding"] },
  ];
  return { runId, participants: [...participants, ...extras], recordedAt: new Date().toISOString() };
}
