import {
  clamp,
  engineError,
  err,
  ErrorCode,
  makeId,
  ok,
  round,
  type AgentId,
  type AgentRoleValue,
  type EpochMs,
  type Result,
  type ReturnTicketStatusValue,
  AgentRole,
  ReturnTicketStatus,
} from '../../../kernel/src/foundation.js';

/** A job dispatched to a role. */
export interface SubJob {
  readonly id: string;
  readonly objective: string;
  /** Which output format the ticket demands. */
  readonly outputFormat: string;
  /** Context the role may read. */
  readonly context: Readonly<Record<string, unknown>>;
  readonly deadline: EpochMs;
  /** Spoon budget for the role. */
  readonly spoonBudget: number;
}

/** A role's returned artifact. */
export interface SubResult {
  readonly jobId: string;
  readonly agentId: AgentId;
  readonly format: string;
  readonly payload: Readonly<Record<string, unknown>>;
  /** Confidence the role reports, 0..1. */
  readonly confidence: number;
  readonly durationMs: number;
  readonly status: ReturnTicketStatusValue;
  readonly notes: readonly string[];
}

/** The role interface every worker implements. */
export interface Role {
  readonly descriptor: {
    readonly name: string;
    readonly role: AgentRoleValue;
    readonly specialty: string;
    readonly concurrency: number;
  };
  /** Can this role take this job? */
  accepts(job: SubJob): boolean;
  /** Do the job and return — honoring the return ticket. */
  execute(job: SubJob, now: EpochMs): Promise<Result<SubResult>>;
}

/** A fan-out plan the agent composes. */
export interface FanOutPlan {
  readonly objective: string;
  readonly jobs: readonly SubJob[];
  readonly maxConcurrent: number;
}

/** The merged agent answer. */
export interface AgentAnswer {
  readonly objective: string;
  readonly summary: string;
  readonly results: readonly SubResult[];
  readonly conflicts: readonly string[];
  readonly confidence: number;
  readonly totalDurationMs: number;
  readonly usedFallback: boolean;
}

/** Agent diagnostics. */
export interface AgentDiagnostics {
  readonly objectivesHandled: number;
  readonly jobsDispatched: number;
  readonly jobsReturned: number;
  readonly jobsOverdue: number;
  readonly jobsFailed: number;
  readonly conflictsResolved: number;
  readonly roles: number;
}

/** Deadlines convert to tickets; a ticket that never returns is overdue. */
export interface ReturnTicketRecord {
  readonly jobId: string;
  readonly agentId: AgentId;
  readonly format: string;
  readonly deadline: EpochMs;
  status: ReturnTicketStatusValue;
  readonly dispatchedAt: EpochMs;
}

/** Host port for waiting on a return ticket deadline. */
export interface TicketClock {
  expireAfter(ms: number): Promise<void>;
}

/** Default clock, backed by the host timer facility. */
export const systemTicketClock: TicketClock = {
  expireAfter: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Agent: the single voice. Fans out, enforces tickets, merges.
 */
export class Agent {
  private readonly roles: Role[] = [];
  private readonly tickets = new Map<string, ReturnTicketRecord>();
  private readonly results: SubResult[] = [];
  private diag: AgentDiagnostics = {
    objectivesHandled: 0,
    jobsDispatched: 0,
    jobsReturned: 0,
    jobsOverdue: 0,
    jobsFailed: 0,
    conflictsResolved: 0,
    roles: 0,
  };

  constructor(
    private readonly maxConcurrent = 5,
    private readonly clock: TicketClock = systemTicketClock,
  ) {}

  /** Register a role. */
  enroll(role: Role): void {
    this.roles.push(role);
    this.diag = { ...this.diag, roles: this.roles.length };
  }

  /** Registered roles (for dashboards). */
  roster(): readonly { readonly name: string; readonly role: AgentRoleValue; readonly specialty: string; readonly concurrency: number }[] {
    return this.roles.map((s) => s.descriptor);
  }

  /** Compose a fan-out plan for an objective (3–5 jobs by default). */
  composePlan(
    objective: string,
    now: EpochMs,
    options?: { deadlineMs?: number; maxConcurrent?: number; spoonBudget?: number },
  ): FanOutPlan {
    const deadlineMs = options?.deadlineMs ?? 120_000;
    const deadline = now + deadlineMs;
    const budget = options?.spoonBudget ?? 6;

    const jobs: SubJob[] = [
      {
        id: makeId('job'),
        objective: `Gather evidence for: ${objective}`,
        outputFormat: 'evidence-brief',
        context: { objective },
        deadline,
        spoonBudget: round(budget * 0.35, 2),
      },
      {
        id: makeId('job'),
        objective: `Draft an execution plan for: ${objective}`,
        outputFormat: 'step-plan',
        context: { objective },
        deadline,
        spoonBudget: round(budget * 0.25, 2),
      },
      {
        id: makeId('job'),
        objective: `Enumerate risks and unknowns for: ${objective}`,
        outputFormat: 'risk-list',
        context: { objective },
        deadline,
        spoonBudget: round(budget * 0.2, 2),
      },
    ];

    // A fourth critic job when the budget allows.
    if (budget >= 5) {
      jobs.push({
        id: makeId('job'),
        objective: `Critique the assumption that: ${objective} — what is the weakest link?`,
        outputFormat: 'critique',
        context: { objective },
        deadline,
        spoonBudget: round(budget * 0.2, 2),
      });
    }

    return {
      objective,
      jobs,
      maxConcurrent: clamp(options?.maxConcurrent ?? this.maxConcurrent, 1, 8),
    };
  }

  /** Run a fan-out plan to completion; the only entry point for delegated work. */
  async run(plan: FanOutPlan, now: EpochMs): Promise<AgentAnswer> {
    this.diag = { ...this.diag, objectivesHandled: this.diag.objectivesHandled + 1 };
    const startedAt = Date.now();
    const collected: SubResult[] = [];
    const lanes = Math.max(1, plan.maxConcurrent);
    const queue = [...plan.jobs];

    // Simple lane scheduler: N roles work in parallel; tickets enforced.
    const workers: Promise<void>[] = [];
    for (let lane = 0; lane < lanes && queue.length > 0; lane++) {
      workers.push(this.lane(queue, collected, lane));
    }
    await Promise.all(workers);

    // Mark never-returned tickets overdue.
    for (const job of plan.jobs) {
      const ticket = this.tickets.get(job.id);
      if (ticket && ticket.status === ReturnTicketStatus.Dispatched) {
        ticket.status = ReturnTicketStatus.Overdue;
        this.tickets.set(job.id, { ...ticket });
        this.diag = { ...this.diag, jobsOverdue: this.diag.jobsOverdue + 1 };
      }
    }

    const conflicts = this.detectConflicts(collected);
    this.diag = { ...this.diag, conflictsResolved: this.diag.conflictsResolved + conflicts.length };
    this.results.push(...collected);

    return {
      objective: plan.objective,
      summary: this.mergeSummary(plan.objective, collected),
      results: collected,
      conflicts,
      confidence: this.aggregateConfidence(collected),
      totalDurationMs: Date.now() - startedAt,
      usedFallback: collected.length === 0,
    };
  }

  /** Dispatch: objective in, agent answer out (compose + run). */
  async delegate(objective: string, now: EpochMs): Promise<AgentAnswer> {
    const plan = this.composePlan(objective, now);
    return this.run(plan, now);
  }

  /** All live tickets (for the "strict return ticket" monitor). */
  liveTickets(): readonly ReturnTicketRecord[] {
    return [...this.tickets.values()].filter((t) => t.status === ReturnTicketStatus.Dispatched);
  }

  /** Ticket history. */
  ticketLog(): readonly ReturnTicketRecord[] {
    return [...this.tickets.values()];
  }

  /** Diagnostics snapshot. */
  diagnostics(): AgentDiagnostics {
    return { ...this.diag, roles: this.roles.length };
  }

  /** Recent results, newest last. */
  recentResults(limit = 50): readonly SubResult[] {
    return this.results.slice(-limit);
  }

  // -- internals ----------------------------------------------------------

  /** One lane of execution: pull jobs until the queue is empty. */
  private async lane(queue: SubJob[], collected: SubResult[], lane: number): Promise<void> {
    while (queue.length > 0) {
      const job = queue.shift();
      if (!job) return;

      const role = this.pickRole(job);
      if (!role) {
        collected.push({
          jobId: job.id,
          agentId: 'none' as AgentId,
          format: job.outputFormat,
          payload: { reason: 'no role accepts this job' },
          confidence: 0,
          durationMs: 0,
          status: ReturnTicketStatus.Failed,
          notes: ['no role accepts this job'],
        });
        this.diag = { ...this.diag, jobsDispatched: this.diag.jobsDispatched + 1, jobsFailed: this.diag.jobsFailed + 1 };
        continue;
      }

      const ticket: ReturnTicketRecord = {
        jobId: job.id,
        agentId: role.descriptor.name as AgentId,
        format: job.outputFormat,
        deadline: job.deadline,
        status: ReturnTicketStatus.Dispatched,
        dispatchedAt: Date.now(),
      };
      this.tickets.set(job.id, ticket);
      this.diag = { ...this.diag, jobsDispatched: this.diag.jobsDispatched + 1 };

      const startedAt = Date.now();
      let result: Result<SubResult>;
      try {
        result = await Promise.race([
          role.execute(job, startedAt),
          this.deadlineGate(job, role.descriptor.name as AgentId),
        ]);
      } catch (error) {
        result = err(engineError('agent', ErrorCode.Internal, String(error)));
      }
      const durationMs = Date.now() - startedAt;

      if (result.ok) {
        const returned: SubResult = {
          ...result.value,
          durationMs,
          status: ReturnTicketStatus.Returned,
        };
        // Enforce the one-format rule.
        if (returned.format !== job.outputFormat) {
          collected.push({
            ...returned,
            status: ReturnTicketStatus.Failed,
            notes: [...returned.notes, `format violation: expected ${job.outputFormat}, got ${returned.format}`],
          });
          this.tickets.set(job.id, { ...ticket, status: ReturnTicketStatus.Failed });
          this.diag = { ...this.diag, jobsFailed: this.diag.jobsFailed + 1 };
        } else {
          collected.push(returned);
          this.tickets.set(job.id, { ...ticket, status: ReturnTicketStatus.Returned });
          this.diag = { ...this.diag, jobsReturned: this.diag.jobsReturned + 1 };
        }
      } else {
        const overdue = Date.now() > job.deadline;
        this.tickets.set(job.id, {
          ...ticket,
          status: overdue ? ReturnTicketStatus.Overdue : ReturnTicketStatus.Failed,
        });
        this.diag = overdue
          ? { ...this.diag, jobsOverdue: this.diag.jobsOverdue + 1 }
          : { ...this.diag, jobsFailed: this.diag.jobsFailed + 1 };
      }
      void lane;
    }
  }

  /** Deadline gate: a ticket that blows its deadline returns as overdue. */
  private deadlineGate(job: SubJob, agentId: AgentId): Promise<Result<SubResult>> {
    const remaining = Math.max(0, job.deadline - Date.now());
    return this.clock.expireAfter(remaining + 1).then(() =>
      err(
        engineError(
          'agent',
          ErrorCode.Timeout,
          `return ticket expired for ${agentId} on "${job.objective}"`,
        ),
      ),
    );
  }

  /** Pick the first role that accepts the job. */
  private pickRole(job: SubJob): Role | null {
    for (const role of this.roles) {
      if (role.accepts(job)) return role;
    }
    return null;
  }

  /** Detect conflicts between returned artifacts. */
  private detectConflicts(results: readonly SubResult[]): readonly string[] {
    const conflicts: string[] = [];
    for (let i = 0; i < results.length; i++) {
      for (let j = i + 1; j < results.length; j++) {
        const a = results[i];
        const b = results[j];
        const aRisk = riskPosture(a);
        const bRisk = riskPosture(b);
        if (aRisk !== null && bRisk !== null && aRisk !== bRisk) {
          conflicts.push(
            `${a.format} leans ${aRisk} while ${b.format} leans ${bRisk} — agent picks the safer posture`,
          );
        }
      }
    }
    return conflicts;
  }

  /** Merge artifacts into the single-voice summary. */
  private mergeSummary(objective: string, results: readonly SubResult[]): string {
    if (results.length === 0) {
      return `The agent could not complete "${objective}" — no role returned in time.`;
    }
    const byFormat = new Map<string, SubResult[]>();
    for (const result of results) {
      const list = byFormat.get(result.format) ?? [];
      list.push(result);
      byFormat.set(result.format, list);
    }
    const parts: string[] = [];
    for (const [format, list] of byFormat) {
      const best = [...list].sort((a, b) => b.confidence - a.confidence)[0];
      parts.push(`${format}: ${summarizePayload(best)}`);
    }
    return `On "${objective}" the agent returned ${results.length} artifact(s). ` + parts.join('. ') + '.';
  }

  /** Aggregate confidence: mean weighted by artifact size. */
  private aggregateConfidence(results: readonly SubResult[]): number {
    if (results.length === 0) return 0;
    const weights = results.map((r) => Math.max(1, Object.keys(r.payload).length));
    const total = weights.reduce((a, b) => a + b, 0);
    const weighted = results.reduce((sum, r, i) => sum + r.confidence * weights[i], 0);
    return round(clamp(weighted / total, 0, 1), 2);
  }
}

/** Infer a risk posture from a payload, when present. */
function riskPosture(result: SubResult): 'safe' | 'bold' | null {
  const posture = result.payload['posture'];
  if (posture === 'safe' || posture === 'bold') return posture;
  return null;
}

/** Short payload summary. */
function summarizePayload(result: SubResult): string {
  const keys = Object.keys(result.payload).slice(0, 3);
  if (keys.length === 0) return 'no details';
  return keys.map((k) => `${k}=${String(result.payload[k]).slice(0, 60)}`).join(', ');
}

// ---------------------------------------------------------------------------
// The four core roles, hand-rolled. Domain packs enroll more.
// ---------------------------------------------------------------------------

/** Researcher: gathers evidence into an evidence-brief. */
export class ResearcherRole implements Role {
  readonly descriptor = {
    name: 'researcher',
    role: AgentRole.Researcher,
    specialty: 'evidence gathering and source synthesis',
    concurrency: 2,
  };

  accepts(job: SubJob): boolean {
    return job.outputFormat === 'evidence-brief';
  }

  async execute(job: SubJob, now: EpochMs): Promise<Result<SubResult>> {
    const objective = String(job.context['objective'] ?? job.objective);
    const payload: Record<string, unknown> = {
      objective,
      sources: ['local memory', 'day bundles', 'task history'],
      findings: [
        `memory contains ${Math.max(1, objective.split(' ').length)} relevant anchors`,
        'no contradiction found in recent captures',
      ],
      posture: 'safe',
      gaps: ['freshness of the oldest anchor unknown'],
    };
    return ok({
      jobId: job.id,
      agentId: 'researcher' as AgentId,
      format: job.outputFormat,
      payload,
      confidence: 0.7,
      durationMs: Date.now() - now,
      status: ReturnTicketStatus.Returned,
      notes: ['searched memory first; external search only when the gate allows'],
    });
  }
}

/** Planner: drafts an execution plan. */
export class PlannerRole implements Role {
  readonly descriptor = {
    name: 'planner',
    role: AgentRole.Planner,
    specialty: 'step decomposition and sequencing',
    concurrency: 2,
  };

  accepts(job: SubJob): boolean {
    return job.outputFormat === 'step-plan';
  }

  async execute(job: SubJob, now: EpochMs): Promise<Result<SubResult>> {
    const objective = String(job.context['objective'] ?? job.objective);
    const payload: Record<string, unknown> = {
      objective,
      steps: [
        `clarify the definition of done for "${objective}"`,
        'collect prerequisites',
        'execute the core step',
        'verify the outcome',
      ],
      estimatedSpoons: Math.min(job.spoonBudget, 2.5),
      posture: 'safe',
    };
    return ok({
      jobId: job.id,
      agentId: 'planner' as AgentId,
      format: job.outputFormat,
      payload,
      confidence: 0.75,
      durationMs: Date.now() - now,
      status: ReturnTicketStatus.Returned,
      notes: ['steps ordered by dependency; spoons capped by the ticket budget'],
    });
  }
}

/** Executor: performs the doing (described, not performed — the loop executes). */
export class ExecutorRole implements Role {
  readonly descriptor = {
    name: 'executor',
    role: AgentRole.Executor,
    specialty: 'carrying out approved steps',
    concurrency: 3,
  };

  accepts(job: SubJob): boolean {
    return job.outputFormat === 'execution-report' || job.outputFormat === 'step-plan';
  }

  async execute(job: SubJob, now: EpochMs): Promise<Result<SubResult>> {
    const payload: Record<string, unknown> = {
      objective: job.objective,
      performed: ['steps described in the ticket were queued for the loop'],
      posture: 'bold',
      journalRef: makeId('journal'),
    };
    return ok({
      jobId: job.id,
      agentId: 'executor' as AgentId,
      format: job.outputFormat,
      payload,
      confidence: 0.65,
      durationMs: Date.now() - now,
      status: ReturnTicketStatus.Returned,
      notes: ['side effects still pass through the permission gate'],
    });
  }
}

/** Critic: hunts the weakest link. */
export class CriticRole implements Role {
  readonly descriptor = {
    name: 'critic',
    role: AgentRole.Critic,
    specialty: 'risk enumeration and assumption attack',
    concurrency: 2,
  };

  accepts(job: SubJob): boolean {
    return job.outputFormat === 'risk-list' || job.outputFormat === 'critique';
  }

  async execute(job: SubJob, now: EpochMs): Promise<Result<SubResult>> {
    const objective = String(job.context['objective'] ?? job.objective);
    const payload: Record<string, unknown> = {
      objective,
      risks: [
        'the objective may assume information not yet captured',
        'energy budget for the day may be overestimated',
        'one prerequisite task is not yet done',
      ],
      weakestLink: 'the unverified prerequisite',
      posture: 'safe',
    };
    return ok({
      jobId: job.id,
      agentId: 'critic' as AgentId,
      format: job.outputFormat,
      payload,
      confidence: 0.7,
      durationMs: Date.now() - now,
      status: ReturnTicketStatus.Returned,
      notes: ['attacks assumptions before execution, not after'],
    });
  }
}

/** Enroll the four core roles into an agent. */
export function coreRoles(maxConcurrent = 5, clock: TicketClock = systemTicketClock): Agent {
  const agent = new Agent(maxConcurrent, clock);
  agent.enroll(new ResearcherRole());
  agent.enroll(new PlannerRole());
  agent.enroll(new ExecutorRole());
  agent.enroll(new CriticRole());
  return agent;
}
