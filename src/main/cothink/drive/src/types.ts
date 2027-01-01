/**
 * ----------------------------------------------------------------------------
 * Drive is the /goal mode: one stated outcome, worked until it is finished.
 * Sessions hold acceptance criteria, steps, stall states, checkpoints, and
 * receipts. The loop never stops silently: it ends only at DONE, BLOCKED,
 * or HALTED, and it says which.
 *
 */

// ---------------------------------------------------------------------------
// Sessions.
// ---------------------------------------------------------------------------

/** Session lifecycle. The only exits from running are on this list. */
export const DriveStatus = {
  Opened: 'opened',
  Planning: 'planning',
  Running: 'running',
  Verifying: 'verifying',
  Blocked: 'blocked',
  AwaitingUser: 'awaiting-user',
  PausedBudget: 'paused-budget',
  Done: 'done',
  HaltedSafety: 'halted-safety',
  Cancelled: 'cancelled',
} as const;
export type DriveStatusValue = (typeof DriveStatus)[keyof typeof DriveStatus];

/** One step in the goal's plan. */
export interface DriveStep {
  readonly id: string;
  readonly title: string;
  readonly why: string;
  readonly status: 'pending' | 'active' | 'done' | 'failed' | 'skipped';
  /** Tactics tried on this step, in order. */
  readonly tacticsTried: readonly string[];
  readonly attempts: number;
  /** What the step produced, as receipt text. */
  readonly receipt: string;
}

/** Stall escalation levels. */
export const StallLevel = {
  None: 'none',
  First: 'first',
  Escalating: 'escalating',
  Critical: 'critical',
} as const;
export type StallLevelValue = (typeof StallLevel)[keyof typeof StallLevel];

/** One goal session. */
export interface DriveSession {
  readonly id: string;
  readonly goal: string;
  readonly label: string;
  readonly status: DriveStatusValue;
  /** Scope the session may act inside, as one line. */
  readonly scope: string;
  readonly criteria: readonly DriveCriterion[];
  readonly steps: readonly DriveStep[];
  readonly activeStepId: string | null;
  readonly stall: { readonly level: StallLevelValue; readonly attempts: number; readonly lastTactic: string };
  readonly checkpoints: readonly DriveCheckpoint[];
  readonly openedAt: number;
  readonly lastActedAt: number;
  readonly closedAt: number | null;
  /** The question asked while awaiting the user, if any. */
  readonly pendingQuestion: string;
  /** The safety line that halted the session, if any. */
  readonly haltReason: string;
}

/** One session policy. */
export interface DriveSessionPolicy {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
  /** Whether the session may pause on budget or must announce and resume. */
  readonly budgetBehavior: 'announce-and-resume' | 'pause-until-user';
  /** Max attempts per step before escalation. */
  readonly maxAttemptsPerStep: number;
  /** Max criteria a session may carry. */
  readonly maxCriteria: number;
  /** Judge a session snapshot. Pure. */
  readonly evaluate: (session: DriveSession, now: number) => readonly string[];
}

// ---------------------------------------------------------------------------
// Criteria.
// ---------------------------------------------------------------------------

/** Kinds of acceptance criteria the verifier can check. */
export const CriterionKind = {
  CommandSucceeds: 'command-succeeds',
  OutputContains: 'output-contains',
  FileExists: 'file-exists',
  FileContains: 'file-contains',
  UrlLoads: 'url-loads',
  TextMatches: 'text-matches',
  CountReaches: 'count-reaches',
  CustomCheck: 'custom-check',
} as const;
export type CriterionKindValue = (typeof CriterionKind)[keyof typeof CriterionKind];

/** Inputs one criterion check receives. */
export interface CriterionContext {
  readonly fs: Readonly<Record<string, import('./foundation').FsNode>>;
  readonly lastCommand?: { readonly command: string; readonly exitCode: number; readonly out: readonly string[] };
  readonly lensPage?: { readonly url: string; readonly status: number; readonly textLength: number };
  readonly now: number;
}

/** Result of one criterion check. */
export interface CriterionResult {
  readonly satisfied: boolean;
  readonly detail: string;
}

/** One acceptance criterion. */
export interface DriveCriterion {
  readonly id: string;
  readonly kind: CriterionKindValue;
  readonly description: string;
  readonly params: Readonly<Record<string, string>>;
  readonly critical: boolean;
  readonly satisfied: boolean;
  readonly lastDetail: string;
  /** Verify the criterion against context. Pure. */
  readonly verify: (ctx: CriterionContext) => CriterionResult;
}

/** One criterion kind spec: how the kind parses, plans, and verifies. */
export interface DriveCriterionKind {
  readonly id: CriterionKindValue;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
  /** Params this kind expects. */
  readonly paramSpec: readonly { readonly key: string; readonly required: boolean; readonly meaning: string }[];
  /** Compile params into a verifier. Pure. */
  readonly compile: (params: Readonly<Record<string, string>>) => (ctx: CriterionContext) => CriterionResult;
  /** One worked example, as data. */
  readonly example: { readonly goal: string; readonly criterion: string };
}

// ---------------------------------------------------------------------------
// Loop.
// ---------------------------------------------------------------------------

/** One loop policy: how the never-stop tick behaves. */
export interface DriveLoopPolicy {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
  /** Actions per tick before the tick yields. */
  readonly actionsPerTick: number;
  /** Whether budget pauses announce before yielding. */
  readonly announcePauses: boolean;
  /** Whether unverified success is treated as failure. */
  readonly verifyBeforeReceipt: boolean;
  /** Max stall attempts before asking the user. */
  readonly stallAskAfter: number;
  /** Advance one session one tick. Pure. */
  readonly advance: (session: DriveSession, ctx: DriveTickContext) => DriveTickOutcome;
}

/** Context one tick receives. */
export interface DriveTickContext {
  readonly now: number;
  readonly budgetLeft: number;
  /** Criterion check results available this tick. */
  readonly checks: Readonly<Record<string, boolean>>;
  /** Safety signals raised this tick. */
  readonly safetyFlags: readonly string[];
}

/** Outcome of one tick. */
export interface DriveTickOutcome {
  readonly status: DriveStatusValue;
  readonly actions: readonly string[];
  readonly narrate: readonly string[];
  readonly ask?: string;
  readonly halt?: string;
  readonly checkpoint?: string;
}

// ---------------------------------------------------------------------------
// Tactics.
// ---------------------------------------------------------------------------

/** One stall tactic. */
export interface DriveTactic {
  readonly id: string;
  readonly name: string;
  readonly situation: string;
  readonly action: string;
  /** What the tactic refuses to do. */
  readonly limits: readonly string[];
  /** Stall level this tactic serves. */
  readonly level: StallLevelValue;
  readonly note: string;
  /** Pick the next step description this tactic produces. Pure. */
  readonly next: (step: DriveStep, session: DriveSession) => string;
}

// ---------------------------------------------------------------------------
// Checkpoints.
// ---------------------------------------------------------------------------

/** One checkpoint. */
export interface DriveCheckpoint {
  readonly id: string;
  readonly at: number;
  readonly note: string;
  /** Resume card: what to re-read before continuing. */
  readonly resumeCard: readonly string[];
  readonly stepIdsDone: readonly string[];
  readonly stepIdsOpen: readonly string[];
}

/** One checkpoint policy. */
export interface DriveCheckpointPolicy {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
  /** Checkpoint every N completed steps. */
  readonly everySteps: number;
  /** Also checkpoint before risky steps. */
  readonly beforeRisky: boolean;
  /** Whether resume cards carry idempotency keys. */
  readonly idempotencyKeys: boolean;
  /** Build one checkpoint from a session. Pure. */
  readonly build: (session: DriveSession, at: number, note: string) => DriveCheckpoint;
}

// ---------------------------------------------------------------------------
// Reports.
// ---------------------------------------------------------------------------

/** One report shape the narrators follow. */
export interface DriveReportShape {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  /** Events this shape narrates: milestone, stall, pause, resume, done, halt. */
  readonly events: readonly string[];
  /** Sentence shapes with slots. */
  readonly lines: readonly string[];
  /** Word budget per narration. */
  readonly wordBudget: number;
  readonly note: string;
  /** Compose the narration. Pure. */
  readonly compose: (detail: DriveReportDetail) => string;
}

/** Inputs one report compose receives. */
export interface DriveReportDetail {
  readonly event: string;
  readonly goal: string;
  readonly step?: string;
  readonly receipt?: string;
  readonly stall?: string;
  readonly next?: string;
  readonly ask?: string;
  readonly halt?: string;
  readonly verifiedCount?: number;
  readonly criteriaCount?: number;
}

// ---------------------------------------------------------------------------
// Slash.
// ---------------------------------------------------------------------------

/** One slash command. */
export interface DriveSlashCommand {
  readonly command: string;
  readonly aliases: readonly string[];
  readonly mode: 'goal-drive' | 'co-think' | 'co-work' | 'journal';
  readonly summary: string;
  /** Grammar the argument line must satisfy. */
  readonly grammar: readonly string[];
  /** Whether the command opens a drive session. */
  readonly opensSession: boolean;
  readonly note: string;
  /** Parse the argument line. Pure. */
  readonly parse: (line: string) => { readonly ok: boolean; readonly goal?: string; readonly issue?: string };
}

// ---------------------------------------------------------------------------
// Expanded goal packs.
// ---------------------------------------------------------------------------

/** One goal pack: criteria and step templates for a class of goals. */
export interface DriveGoalPack {
  readonly id: string;
  readonly name: string;
  readonly goalClass: string;
  readonly purpose: string;
  /** Criteria templates this pack ships, with params. */
  readonly criteriaTemplates: readonly { readonly kind: CriterionKindValue; readonly description: string; readonly params: Readonly<Record<string, string>> }[];
  /** Step templates, ordered. */
  readonly stepTemplates: readonly { readonly title: string; readonly why: string }[];
  /** Tactics this goal class favors. */
  readonly preferTactics: readonly string[];
  readonly notes: readonly string[];
}

// ---------------------------------------------------------------------------
// Counters and state.
// ---------------------------------------------------------------------------

/** Drive engine counters. */
export interface DriveCounters {
  readonly sessionsOpened: number;
  readonly ticks: number;
  readonly stepsDone: number;
  readonly stepsFailed: number;
  readonly tacticsTried: number;
  readonly asksIssued: number;
  readonly halts: number;
  readonly completions: number;
  readonly checkpoints: number;
  readonly resumes: number;
}

export const emptyDriveCounters = (): DriveCounters => ({
  sessionsOpened: 0,
  ticks: 0,
  stepsDone: 0,
  stepsFailed: 0,
  tacticsTried: 0,
  asksIssued: 0,
  halts: 0,
  completions: 0,
  checkpoints: 0,
  resumes: 0,
});

/** Serializable drive state. */
export interface DriveState {
  readonly counters: DriveCounters;
  readonly sessions: readonly DriveSession[];
}
