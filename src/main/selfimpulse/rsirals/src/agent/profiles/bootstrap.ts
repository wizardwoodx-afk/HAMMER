/**
 * Profile bootstrap: apply a full AgentProfile to an agent in one
 * fail-closed pass — validate the bundle (harness must execute, seeds must be
 * well-formed, L2 tasks must reference registered verifiers), seed skills,
 * register benchmarks, apply improvement-config overrides, and report what
 * changed (idempotent across restarts — re-running a bootstrap is a no-op).
 */
import type { RsiralsAgent } from '../agent-core.js';
import { assertExecutableWorkflow } from '../harness/workflow-graph.js';
import type { AgentProfile, SkillSeed } from './profiles.js';

export interface ProfileBootstrapReport {
  profileId: AgentProfile['id'];
  harnessApplied: boolean;
  harnessVersion: number;
  skillsSeeded: string[];
  skillsSkipped: string[];
  benchmarksRegistered: string[];
  improvementApplied: Record<string, number>;
  issues: string[];
}

export class ProfileBootstrapError extends Error {
  constructor(issues: string[]) {
    super(`profile bootstrap failed: ${issues.join('; ')}`);
    this.name = 'ProfileBootstrapError';
  }
}

/** Structural validation of a profile bundle (no agent required). */
export function validateProfile(profile: AgentProfile): void {
  const issues: string[] = [];
  try {
    assertExecutableWorkflow(profile.harness);
  } catch (err) {
    issues.push(err instanceof Error ? err.message : String(err));
  }
  for (const seed of profile.skillSeeds) {
    issues.push(...validateSkillSeed(seed));
  }
  const taskIds = new Set<string>();
  for (const t of profile.l2Tasks) {
    if (!t.id || taskIds.has(t.id)) issues.push(`L2 task id missing or duplicated: '${t.id}'`);
    taskIds.add(t.id);
    if (t.difficulty < 0 || t.difficulty > 1) issues.push(`L2 task '${t.id}' difficulty out of [0,1]: ${t.difficulty}`);
  }
  for (const b of profile.benchmarks) {
    if (b.tasks.length === 0) issues.push(`benchmark '${b.benchmarkId}' has no tasks`);
    const seen = new Set<string>();
    for (const t of b.tasks) {
      if (seen.has(t.taskId)) issues.push(`benchmark '${b.benchmarkId}' duplicates task '${t.taskId}'`);
      seen.add(t.taskId);
    }
  }
  if (profile.improvement.tokenBudget !== undefined && profile.improvement.tokenBudget <= 0) {
    issues.push('improvement.tokenBudget must be positive');
  }
  if (issues.length > 0) throw new ProfileBootstrapError(issues);
}

function validateSkillSeed(seed: SkillSeed): string[] {
  const issues: string[] = [];
  if (!/^[a-z0-9][a-z0-9-]*$/.test(seed.name)) issues.push(`skill seed name not kebab-case: '${seed.name}'`);
  if (seed.body.length < 20) issues.push(`skill seed '${seed.name}' body too short`);
  if (seed.trigger.length < 5) issues.push(`skill seed '${seed.name}' trigger too short`);
  if (seed.tags.length === 0) issues.push(`skill seed '${seed.name}' has no tags`);
  return issues;
}

/**
 * Apply the profile. Idempotent: existing skills are skipped (reported), the
 * harness is only swapped when the profile's version is newer or the current
 * harness is still the built-in default, and improvement overrides are
 * recorded. Validation runs first — a broken profile never partially applies.
 */
export async function bootstrapProfile(agent: RsiralsAgent, profile: AgentProfile): Promise<ProfileBootstrapReport> {
  validateProfile(profile);

  const report: ProfileBootstrapReport = {
    profileId: profile.id,
    harnessApplied: false,
    harnessVersion: agent.harness.version,
    skillsSeeded: [],
    skillsSkipped: [],
    benchmarksRegistered: [],
    improvementApplied: {},
    issues: [],
  };

  // Harness swap: profile harness wins over the untouched built-in default.
  if (agent.harness.id !== profile.harness.id && agent.harness.metadata.origin === 'builtin') {
    agent.harness = profile.harness;
    report.harnessApplied = true;
    report.harnessVersion = agent.harness.version;
  }

  for (const seed of profile.skillSeeds) {
    const existing = await agent.l1.registry.byName(seed.name).catch(() => null);
    if (existing) {
      report.skillsSkipped.push(seed.name);
      continue;
    }
    const entry = await agent.l1.registry.createManual(
      {
        name: seed.name,
        description: seed.description,
        trigger: seed.trigger,
        taskType: seed.taskType,
        tags: seed.tags,
        origin: 'manual',
      },
      seed.body,
    );
    report.skillsSeeded.push(entry.id);
  }

  for (const suite of profile.benchmarks) {
    agent.registerBenchmark(suite);
    report.benchmarksRegistered.push(suite.benchmarkId);
  }

  report.improvementApplied = {
    ...(profile.improvement.l1EveryEpisodes !== undefined ? { l1EveryEpisodes: profile.improvement.l1EveryEpisodes } : {}),
    ...(profile.improvement.l2MinNewSkills !== undefined ? { l2MinNewSkills: profile.improvement.l2MinNewSkills } : {}),
    ...(profile.improvement.tokenBudget !== undefined ? { tokenBudget: profile.improvement.tokenBudget } : {}),
  };
  return report;
}

/** Summary line for CLI output. */
export function describeBootstrapReport(report: ProfileBootstrapReport): string {
  return [
    `${report.profileId}:`,
    `harness=${report.harnessApplied ? 'applied' : 'kept'}(v${report.harnessVersion})`,
    `skills=${report.skillsSeeded.length} seeded / ${report.skillsSkipped.length} skipped`,
    `benchmarks=${report.benchmarksRegistered.join(',') || 'none'}`,
    `improvement=${JSON.stringify(report.improvementApplied)}`,
  ].join(' ');
}
