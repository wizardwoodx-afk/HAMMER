/** The horizon scales planning works across. */
export const HorizonScale = {
  Today: 'today',
  Week: 'week',
  Month: 'month',
  Quarter: 'quarter',
} as const;

export type HorizonScaleValue = (typeof HorizonScale)[keyof typeof HorizonScale];

/** One item the runway carries. */
export interface RunwayItem {
  readonly id: string;
  readonly title: string;
  readonly dueAt: number | null;
  /** Spoon cost per the energy model, 0..10. */
  readonly spoonCost: number;
  /** Item ids this one depends on. */
  readonly dependsOn: readonly string[];
  readonly scale: HorizonScaleValue;
  /** 0..1 progress already made. */
  readonly progress: number;
}

/** One rung of a milestone ladder. */
export interface LadderRung {
  readonly id: string;
  readonly title: string;
  readonly targetAt: number;
  readonly itemIds: readonly string[];
  readonly complete: boolean;
}

/** A milestone ladder over a set of items. */
export interface MilestoneLadder {
  readonly id: string;
  readonly templateId: string;
  readonly title: string;
  readonly rungs: readonly LadderRung[];
  /** 0..1 share of rungs complete. */
  readonly completion: number;
}

/** A runway plan for one scale. */
export interface RunwayPlan {
  readonly id: string;
  readonly scale: HorizonScaleValue;
  readonly at: number;
  readonly strategyId: string;
  readonly orderedItems: readonly RunwayItem[];
  readonly ladder: MilestoneLadder | null;
  /** 0..1 how well the plan fits the user's energy and rhythms. */
  readonly energyFit: number;
  /** Warnings attached at planning time. */
  readonly warnings: readonly string[];
  readonly rationale: string;
}

/** One recorded attempt of a proactive action. */
export interface AttemptRecord {
  readonly id: string;
  /** The action class, e.g. 'draft-follow-up' or 'schedule-hold'. */
  readonly actionClass: string;
  readonly at: number;
  readonly outcome: AttemptOutcomeValue;
  readonly latencyMs: number;
  readonly retries: number;
  readonly note?: string;
}

/** Attempt outcomes. */
export const AttemptOutcome = {
  Success: 'success',
  Failed: 'failed',
  Timeout: 'timeout',
  Cancelled: 'cancelled',
} as const;

export type AttemptOutcomeValue = (typeof AttemptOutcome)[keyof typeof AttemptOutcome];

/** Circuit breaker states for an action class. */
export const BreakerState = {
  Closed: 'closed',
  Open: 'open',
  HalfOpen: 'half-open',
} as const;

export type BreakerStateValue = (typeof BreakerState)[keyof typeof BreakerState];

/** Reliability scorecard for one action class. */
export interface ReliabilityScore {
  readonly actionClass: string;
  readonly successRate: number;
  readonly sampleSize: number;
  /** Negative = degrading, positive = improving. */
  readonly trend: number;
  readonly breaker: BreakerStateValue;
  /** Opened when the breaker tripped; null when closed. */
  readonly trippedAt: number | null;
}

/** A forward projection with severity. */
export interface Projection {
  readonly id: string;
  readonly projectorId: string;
  readonly at: number;
  /** 'info' | 'warning' | 'critical'. */
  readonly severity: 'info' | 'warning' | 'critical';
  readonly title: string;
  readonly detail: string;
  /** Suggested mitigation, may be empty. */
  readonly mitigation: string;
}

/** A scheduling slot shaped by the working style. */
export interface WorkstyleSlot {
  readonly startAt: number;
  readonly endAt: number;
  /** 'deep' | 'admin' | 'comms' | 'rest'. */
  readonly kind: 'deep' | 'admin' | 'comms' | 'rest';
  /** 0..1 quality of the slot for the proposed action. */
  readonly quality: number;
  readonly rationale: string;
}

/** What a runway strategy declares. */
export interface RunwayStrategySpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Scales this strategy serves. */
  readonly scales: readonly HorizonScaleValue[];
}

/** What a reliability policy declares. */
export interface ReliabilityPolicySpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

/** What a projector declares. */
export interface ProjectorSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

/** What a workstyle strategy declares. */
export interface WorkstyleStrategySpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

/** What a long-horizon playbook declares. */
export interface HorizonPlaybookSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Trigger condition prose. */
  readonly trigger: string;
  /** Ordered phase titles. */
  readonly phases: readonly string[];
  /** Exit criteria prose. */
  readonly exit: string;
  /** Failure modes prose. */
  readonly failureModes: readonly string[];
}

/** What a heartbeat cadence model declares. */
export interface CadenceModelSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Base interval in ms. */
  readonly baseMs: number;
}

/** What a ladder template declares. */
export interface LadderTemplateSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Number of rungs the template builds by default. */
  readonly rungs: number;
}

/** Diagnostics for the horizon system. */
export interface HorizonDiagnostics {
  readonly attempts: number;
  readonly breakersOpen: number;
  readonly plans: number;
  readonly projections: number;
  readonly criticalProjections: number;
  readonly ladders: number;
}
