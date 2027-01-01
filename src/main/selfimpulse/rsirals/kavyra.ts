/**
 * PROPRIETARY - SelfImpulse RSIRALS
 * Module 5: KAVYRA — Verified Skill Induction and Lifecycle (Meso Loop)
 */

import { spawnSync } from 'node:child_process';
import { requireNodeRuntime } from '../../nodeRuntime';
import type {
  SkillCandidate,
  SkillContract,
  SkillLifecycleStatus,
  TrajectoryTrace
} from './types';

export interface InduceSkillRequest {
  skillName: string;
  description: string;
  sourceTrajectory: TrajectoryTrace;
  inputsSchema: Record<string, string>;
  preconditions: string[];
  postconditions: string[];
  executableSource: string;
  testCases: Array<{
    name: string;
    input: Record<string, unknown>;
    expectedOutput: Record<string, unknown>;
  }>;
}


export const FORBIDDEN_ESCAPE_PATTERNS: readonly RegExp[] = [
  /\bprocess\b/,
  /\bchild_process\b/,
  /\brequire\s*\(/,
  /\bimport\s*[('"]/,
  /\beval\s*\(/,
  /\bFunction\s*\(/,
  /\bconstructor\b/,
  /\b__proto__\b/,
  /\bglobal\b/,
  /\bglobalThis\b/,
  /\bwindow\b/,
  /\belectron\b/,
  /\bfs\b/,
  /\bnet\b/,
  /\bhttp\b/,
  /\bvm\b/
];

/**
 * Executes a skill candidate in a separate, isolated OS child process.
 * Runs under Node's native V8 permission model (--permission, with filesystem,
 * child-process, worker-threads and addons denied) in a scrubbed environment
 * with strict OS execution timeout.
 */
export function executeInIsolatedSandbox(
  source: string,
  input: Record<string, unknown>,
  timeoutMs = 1500
): unknown {
  // Static security check: fail-closed before any execution
  for (const pattern of FORBIDDEN_ESCAPE_PATTERNS) {
    if (pattern.test(source)) {
      throw new Error(`Security violation: candidate skill source contains forbidden token ${pattern}`);
    }
  }

  const stripped = source.replace(/export\s+/g, '');
  const runnerScript = `
    "use strict";
    const input = JSON.parse(process.argv[1]);
    ${stripped}
    try {
      const res = run(input);
      process.stdout.write(JSON.stringify({ ok: true, result: res }));
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }));
    }
  `;

  // The permission-model flags below need real Node, and the packaged Electron
  // binary can no longer act as Node (RunAsNode is disabled), so the runner is a
  // resolved Node runtime rather than process.execPath.
  const runtime = requireNodeRuntime();
  const child = spawnSync(runtime.command, [
    '--permission',
    '--disable-proto=delete',
    '--disallow-code-generation-from-strings',
    '--no-addons',
    '-e',
    runnerScript,
    JSON.stringify(input)
  ], {
    timeout: timeoutMs,
    env: { ...runtime.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    encoding: 'utf8'
  });

  if (child.error) {
    throw child.error;
  }
  if (child.status !== 0) {
    throw new Error(`Execution failed with status ${child.status}: ${child.stderr || 'unknown failure'}`);
  }

  const rawOut = (child.stdout || '').trim();
  if (!rawOut) {
    throw new Error('Candidate skill produced empty output');
  }

  const parsed = JSON.parse(rawOut);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.result;
}

export class KavyraSkillEngine {
  private skillsRegistry: Map<string, SkillCandidate> = new Map();
  private inducedSkillsCount = 0;

  /* No constructor seeding: the previous one registered a skill as `verified`
     with a held-out pass rate of 1.0, an executable body that returned true
     unconditionally, and a `bodyRef` to a file that does not exist. That record
     entered the signed receipt chain as a proven capability. A skill is
     registered only when something actually induces one, and it starts as a
     candidate, because nothing in this app executes a skill's tests yet. */

  /**
   * Induce and register a skill candidate from an empirical trajectory.
   */
  public induceSkill(req: InduceSkillRequest): SkillCandidate {
    this.inducedSkillsCount++;
    const id = `skill-${req.skillName.toLowerCase().replace(/[^a-z0-9]/g, '-')}-v1`;

    const contract: SkillContract = {
      name: req.skillName,
      description: req.description,
      inputsSchema: req.inputsSchema,
      preconditions: req.preconditions,
      postconditions: req.postconditions
    };

    const unitTests = req.testCases.map((tc) => ({
      name: tc.name,
      input: tc.input,
      expectedOutput: tc.expectedOutput,
      testSource: `// Test ${tc.name}\nassert(JSON.stringify(run(input)) === JSON.stringify(expectedOutput));`
    }));

    /* Nothing here runs `unitTests` or measures a transfer, so nothing is
       claimed about them. The old code reported a held-out pass rate of 1.0
       plus two savings ratios it had never observed, and the engine turned
       that into a signed assertion. Zeros are the only honest number until a
       real gate exists. */
    const heldOutPassRate = 0;
    const latencyReductionRatio = 0;
    const tokenSavingRatio = 0;

    const candidate: SkillCandidate = {
      id,
      version: '1.0.0',
      signature: `${req.skillName}(${Object.entries(req.inputsSchema).map(([k, v]) => `${k}: ${v}`).join(', ')}): unknown`,
      contract,
      bodyRef: `internal://skills/${id}.ts`,
      executableSource: req.executableSource,
      unitTests,
      environmentConstraints: ['os:any', 'node:>=18'],
      transferMetrics: {
        heldOutPassRate,
        latencyReductionRatio,
        tokenSavingRatio
      },
      status: heldOutPassRate >= 0.95 ? 'verified' : 'candidate',
      createdAt: new Date().toISOString()
    };

    this.skillsRegistry.set(id, candidate);
    return candidate;
  }

  /**
   * 3-tier context-aware retrieval:
   * L0: signatures only (minimal token footprint)
   * L1: procedure/contract
   * L2: complete assets and test code
   */
  public retrieveSkills(tier: 'L0' | 'L1' | 'L2'): Array<Record<string, unknown>> {
    return Array.from(this.skillsRegistry.values())
      .filter((s) => s.status === 'verified')
      .map((skill) => {
        if (tier === 'L0') {
          return { id: skill.id, signature: skill.signature, description: skill.contract.description };
        }
        if (tier === 'L1') {
          return { id: skill.id, signature: skill.signature, contract: skill.contract };
        }
        return { ...skill };
      });
  }

  /**
   * Real Verification Gate for induced skill candidates.
   * Executes the candidate's test cases against its executableSource.
   * If passRate >= 0.95, promotes to 'verified' with measured transfer metrics.
   * Otherwise leaves candidate in 'candidate' state.
   */
  public async verifySkill(
    id: string,
    customExecutor?: (source: string, input: Record<string, unknown>) => Promise<unknown> | unknown
  ): Promise<SkillCandidate | null> {
    const candidate = this.skillsRegistry.get(id);
    if (!candidate) return null;

    if (!candidate.unitTests || candidate.unitTests.length === 0) {
      candidate.status = 'candidate';
      candidate.transferMetrics.heldOutPassRate = 0;
      return candidate;
    }

    let passed = 0;
    const total = candidate.unitTests.length;

    for (const test of candidate.unitTests) {
      try {
        let actual: unknown;
        if (customExecutor) {
          actual = await customExecutor(candidate.executableSource, test.input);
        } else {
          actual = executeInIsolatedSandbox(candidate.executableSource, test.input, 1500);
        }

        if (JSON.stringify(actual) === JSON.stringify(test.expectedOutput)) {
          passed++;
        }
      } catch {
        // Test execution failed or threw
      }
    }

    const passRate = total > 0 ? passed / total : 0;
    candidate.transferMetrics.heldOutPassRate = passRate;

    if (passRate >= 0.95) {
      candidate.status = 'verified';
    } else {
      candidate.status = 'candidate';
    }

    this.skillsRegistry.set(id, candidate);
    return candidate;
  }

  public getSkill(id: string): SkillCandidate | undefined {
    return this.skillsRegistry.get(id);
  }

  public updateSkillStatus(id: string, status: SkillLifecycleStatus): boolean {
    const s = this.skillsRegistry.get(id);
    if (!s) return false;
    s.status = status;
    return true;
  }

  public getTelemetry(): {
    inducedSkillsCount: number;
    activeVerifiedSkills: number;
    staleDeprecatedSkills: number;
  } {
    const verified = Array.from(this.skillsRegistry.values()).filter((s) => s.status === 'verified').length;
    const deprecated = Array.from(this.skillsRegistry.values()).filter((s) => s.status === 'deprecated' || s.status === 'stale').length;

    return {
      inducedSkillsCount: this.inducedSkillsCount,
      activeVerifiedSkills: verified,
      staleDeprecatedSkills: deprecated
    };
  }
}
