import { describe, expect, it } from 'vitest';
import {
  Agent,
  coreRoles,
  CriticRole,
  PlannerRole,
  ResearcherRole,
  type Role,
  type SubJob,
  type SubResult,
  type TicketClock,
} from '@co-think/agents';
import { ok, type Result } from '../../kernel/src/foundation.js';

const NOW = 1_700_000_000_000;

const neverExpire: TicketClock = {
  expireAfter: () => new Promise<void>(() => {}),
};

function job(format: string, objective = 'test objective'): SubJob {
  return {
    id: `job_${format}`,
    objective,
    outputFormat: format,
    context: { objective },
    deadline: NOW + 120_000,
    spoonBudget: 2,
  };
}

function fixedRole(name: string, format: string, posture: 'safe' | 'bold', confidence = 0.8): Role {
  return {
    descriptor: { name, role: 'researcher', specialty: 'test role', concurrency: 1 },
    accepts: (j: SubJob) => j.outputFormat === format,
    execute: async (j: SubJob, at: number): Promise<Result<SubResult>> =>
      ok({
        jobId: j.id,
        agentId: name as SubResult['agentId'],
        format: j.outputFormat,
        payload: { objective: j.objective, posture, detail: name },
        confidence,
        durationMs: Math.max(0, 1_700_000_000_001 - at),
        status: 'returned',
        notes: [],
      }),
  };
}

describe('Agent fan-out', () => {
  it('composes three jobs by default and a fourth critic when budget allows', () => {
    const agent = new Agent(4, neverExpire);
    const small = agent.composePlan('ship release', NOW, { spoonBudget: 3 });
    expect(small.jobs).toHaveLength(3);
    expect(small.jobs.map((j) => j.outputFormat)).toEqual([
      'evidence-brief',
      'step-plan',
      'risk-list',
    ]);
    expect(small.jobs.every((j) => j.deadline === NOW + 120_000)).toBe(true);

    const full = agent.composePlan('ship release', NOW, { spoonBudget: 6 });
    expect(full.jobs).toHaveLength(4);
    expect(full.jobs[3]?.outputFormat).toBe('critique');
    expect(agent.composePlan('x', NOW, { maxConcurrent: 99 }).maxConcurrent).toBe(8);
  });

  it('runs a plan through roles and merges a single answer with diagnostics', async () => {
    const agent = new Agent(3, neverExpire);
    agent.enroll(new ResearcherRole());
    agent.enroll(new PlannerRole());
    agent.enroll(new CriticRole());
    const plan = agent.composePlan('rewrite docs', NOW, { spoonBudget: 3 });
    const answer = await agent.run(plan, NOW);

    expect(answer.results).toHaveLength(3);
    expect(answer.usedFallback).toBe(false);
    expect(answer.summary).toContain('rewrite docs');
    expect(answer.confidence).toBeGreaterThan(0);
    expect(answer.confidence).toBeLessThanOrEqual(1);
    expect(answer.conflicts).toEqual([]);
    const diag = agent.diagnostics();
    expect(diag.objectivesHandled).toBe(1);
    expect(diag.jobsDispatched).toBe(3);
    expect(diag.jobsReturned).toBe(3);
    expect(diag.roles).toBe(3);
    expect(agent.ticketLog()).toHaveLength(3);
    expect(agent.liveTickets()).toHaveLength(0);
    expect(agent.recentResults(2)).toHaveLength(2);
  });

  it('detects opposed risk postures across returned artifacts', async () => {
    const agent = new Agent(2, neverExpire);
    agent.enroll(fixedRole('safe-role', 'evidence-brief', 'safe'));
    agent.enroll(fixedRole('bold-role', 'risk-list', 'bold'));

    const plan = {
      objective: 'choose a path',
      now: NOW,
      maxConcurrent: 2,
      jobs: [job('evidence-brief'), job('risk-list')],
    };
    const answer = await agent.run(plan, NOW);
    expect(answer.conflicts).toHaveLength(1);
    expect(answer.conflicts[0]).toContain('safer posture');
    expect(answer.results).toHaveLength(2);
  });

  it('marks a returned artifact as failed when its format violates the ticket', async () => {
    const agent = new Agent(1, neverExpire);
    agent.enroll({
      descriptor: { name: 'violating-role', role: 'researcher', specialty: 'test', concurrency: 1 },
      accepts: (j: SubJob) => j.outputFormat === 'evidence-brief',
      execute: async (j: SubJob, at: number): Promise<Result<SubResult>> =>
        ok({
          jobId: j.id,
          agentId: 'violating-role' as SubResult['agentId'],
          format: 'step-plan',
          payload: { detail: 'wrong format' },
          confidence: 0.5,
          durationMs: Math.max(0, 1_700_000_000_001 - at),
          status: 'returned',
          notes: [],
        }),
    });
    const answer = await agent.run(
      { objective: 'violation', now: NOW, maxConcurrent: 1, jobs: [job('evidence-brief')] },
      NOW,
    );
    expect(answer.results[0]?.status).toBe('failed');
    expect(answer.results[0]?.notes.join(' ')).toContain('format violation');
    expect(agent.diagnostics().jobsFailed).toBe(1);
  });

  it('records a failed result when no role accepts a job', async () => {
    const agent = new Agent(2, neverExpire);
    const answer = await agent.run(
      { objective: 'orphan', now: NOW, maxConcurrent: 1, jobs: [job('unhandled-format')] },
      NOW,
    );
    expect(answer.results).toHaveLength(1);
    expect(answer.results[0]?.status).toBe('failed');
    expect(answer.results[0]?.confidence).toBe(0);
    expect(answer.usedFallback).toBe(false);
    expect(agent.diagnostics().jobsFailed).toBe(1);
  });

  it('delegates compose and run in one call', async () => {
    const agent = coreRoles(2, neverExpire);
    const answer = await agent.delegate('prepare a brief', NOW);
    expect(answer.objective).toBe('prepare a brief');
    expect(answer.results.length).toBeGreaterThanOrEqual(3);
    expect(agent.diagnostics().objectivesHandled).toBe(1);
  });
});
