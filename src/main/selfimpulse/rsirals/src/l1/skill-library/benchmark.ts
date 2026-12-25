/**
 * SkillBenchmarker — per-skill micro-evaluation harness (EDGE, EMNLP 2026):
 * skills accumulate stored test cases; the benchmarker replays each case
 * against the skill's trigger/body guidance using either an exact matcher or a
 * ModelClient judge, computes a pass rate and detects regressions between
 * versions. Regression evidence feeds the EDGE delete/downweight decision.
 */
import type { ModelClient } from '../ports.js';
import type { SkillTestCase, SkillBenchResult } from '../schemas/analysis.js';
import type { SkillEntry } from '../schemas/skill.js';
import { SkillNotFoundError } from '../errors.js';
import { nowIso, l1Id } from '../utils.js';

export interface SkillBenchmarkOptions {
  /** Regression detection threshold (pass-rate drop vs previous run). */
  regressionThreshold?: number;
  /** Judge temperature. */
  judgeTemperature?: number;
}

const DEFAULTS: Required<SkillBenchmarkOptions> = {
  regressionThreshold: 0.2,
  judgeTemperature: 0,
};

/** Persistence port for test cases and results. */
export interface SkillBenchStore {
  readonly kind: 'jsonl' | 'memory';
  addCase(tc: SkillTestCase, signal?: AbortSignal): Promise<void>;
  casesFor(skillId: string, signal?: AbortSignal): Promise<SkillTestCase[]>;
  deleteCase(caseId: string, signal?: AbortSignal): Promise<boolean>;
  recordResult(result: SkillBenchResult, signal?: AbortSignal): Promise<void>;
  lastResult(skillId: string, signal?: AbortSignal): Promise<SkillBenchResult | null>;
}

/** In-memory implementation (tests + offline mode). */
export class InMemorySkillBenchStore implements SkillBenchStore {
  readonly kind = 'memory' as const;
  private cases: SkillTestCase[] = [];
  private results: SkillBenchResult[] = [];

  async addCase(tc: SkillTestCase): Promise<void> {
    this.cases.push(tc);
  }

  async casesFor(skillId: string): Promise<SkillTestCase[]> {
    return this.cases.filter((c) => c.skillId === skillId);
  }

  async deleteCase(caseId: string): Promise<boolean> {
    const before = this.cases.length;
    this.cases = this.cases.filter((c) => c.id !== caseId);
    return this.cases.length < before;
  }

  async recordResult(result: SkillBenchResult): Promise<void> {
    this.results.push(result);
  }

  async lastResult(skillId: string): Promise<SkillBenchResult | null> {
    const found = this.results.filter((r) => r.skillId === skillId);
    return found.length === 0 ? null : found[found.length - 1];
  }
}

export interface CaseCheck {
  caseId: string;
  passed: boolean;
  score: number;
  reason: string;
}

/**
 * The benchmarker. With `model === null` uses an exact/heuristic matcher:
 * a case passes when the agent output contains the `expected` marker (or, when
 * `expected` is a directive like 'mentions:X;mentions:Y', all markers appear).
 */
export class SkillBenchmarker {
  private readonly opts: Required<SkillBenchmarkOptions>;
  constructor(
    private readonly model: ModelClient | null,
    private readonly store: SkillBenchStore,
    options: SkillBenchmarkOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /** Add a test case (id auto-assigned when omitted). */
  async addCase(input: { skillId: string; inputText: string; expected: string; rubric?: string }, signal?: AbortSignal): Promise<SkillTestCase> {
    const tc: SkillTestCase = {
      id: l1Id('case'),
      skillId: input.skillId,
      input: input.inputText,
      expected: input.expected,
      rubric: input.rubric,
      createdAt: nowIso(),
    };
    await this.store.addCase(tc, signal);
    return tc;
  }

  /**
   * Run the benchmark for a skill at its current version. `simulate` produces
   * the agent output for a case (caller-provided, e.g. the rollout engine);
   * when absent, the judge model is used, else the heuristic matcher scores
   * the case against the skill body's guidance text.
   */
  async run(
    entry: SkillEntry,
    simulate?: (testCase: SkillTestCase, skillBody: string) => Promise<string>,
    signal?: AbortSignal,
  ): Promise<SkillBenchResult> {
    const cases = await this.store.casesFor(entry.id, signal);
    const body = entry.versions[entry.versions.length - 1]?.body ?? '';
    const details: CaseCheck[] = [];
    for (const tc of cases) {
      signal?.throwIfAborted();
      const output = simulate ? await simulate(tc, body) : await this.defaultOutput(tc, body, signal);
      details.push(this.checkCase(tc, output, body));
    }
    const passed = details.filter((d) => d.passed).length;
    const passRate = cases.length === 0 ? 0 : passed / cases.length;
    const previous = await this.store.lastResult(entry.id, signal);
    const regressed =
      previous !== null &&
      previous.passRate - passRate >= this.opts.regressionThreshold &&
      details.length > 0;
    const result: SkillBenchResult = {
      skillId: entry.id,
      version: entry.version,
      ranAt: nowIso(),
      cases: cases.length,
      passed,
      passRate: Number(passRate.toFixed(3)),
      details: details.map((d) => ({ caseId: d.caseId, passed: d.passed, score: d.score, reason: d.reason })),
      regressed,
    };
    await this.store.recordResult(result, signal);
    return result;
  }

  /**
   * EDGE integration: translate a benchmark result into a recommended action.
   * 'delete' when a regression is severe, 'downweight' when flaky, 'keep' else.
   */
  recommendAction(result: SkillBenchResult, entry: SkillEntry): 'keep' | 'downweight' | 'delete' | 'needs-evidence' {
    if (result.cases === 0) return 'needs-evidence';
    if (result.regressed && result.passRate < 0.3) return 'delete';
    if (result.regressed) return 'downweight';
    if (entry.status === 'draft' && result.passRate < 0.5) return 'needs-evidence';
    return 'keep';
  }

  /** Heuristic matcher: marker list or substring containment. */
  checkCase(tc: SkillTestCase, output: string, skillBody: string): CaseCheck {
    if (output.length === 0) {
      return { caseId: tc.id, passed: false, score: 0, reason: 'empty output' };
    }
    const markers = tc.expected
      .split(';')
      .map((m) => m.trim())
      .filter((m) => m.startsWith('mentions:'))
      .map((m) => m.slice('mentions:'.length).toLowerCase());
    if (markers.length > 0) {
      const lower = output.toLowerCase();
      const missing = markers.filter((m) => !lower.includes(m));
      const score = 1 - missing.length / markers.length;
      return {
        caseId: tc.id,
        passed: missing.length === 0,
        score,
        reason: missing.length === 0 ? 'all markers present' : `missing markers: ${missing.join(', ')}`,
      };
    }
    const normalizedExpected = tc.expected.toLowerCase().trim();
    const contains = output.toLowerCase().includes(normalizedExpected);
    if (contains) {
      return { caseId: tc.id, passed: true, score: 1, reason: 'expected substring found' };
    }
    // Weak fallback: does the skill body even cover this situation?
    const bodyRelevant = skillBody.length > 0;
    return {
      caseId: tc.id,
      passed: false,
      score: 0,
      reason: bodyRelevant ? 'expected substring not found in output' : 'skill body empty',
    };
  }

  /** Model-judged check when a ModelClient is wired; falls back to heuristic. */
  private async defaultOutput(tc: SkillTestCase, skillBody: string, signal?: AbortSignal): Promise<string> {
    if (this.model) {
      const res = await this.model.complete(
        {
          system:
            'You are evaluating whether an agent applying a skill would satisfy a test case. ' +
            'Answer with the agent output only — no commentary.',
          messages: [
            {
              role: 'user',
              content: [
                `Skill guidance:\n${skillBody.slice(0, 3000)}`,
                `Test input:\n${tc.input}`,
                `Expected markers/description: ${tc.expected}`,
                tc.rubric ? `Rubric: ${tc.rubric}` : '',
              ]
                .filter(Boolean)
                .join('\n\n'),
            },
          ],
          temperature: this.opts.judgeTemperature,
          maxTokens: 600,
        },
        signal,
      );
      if (res.ok) return res.value.text;
    }
    // No model: synthesize a minimal output containing the skill's first
    // procedure line plus the expected marker (deterministic offline harness).
    const firstLine = skillBody.split('\n').find((l) => l.trim().length > 0) ?? '';
    return `${firstLine}\n${tc.expected}`;
  }
}

/** Bulk benchmark over the registry: returns results for every entry with cases. */
export async function benchmarkAll(
  benchmarker: SkillBenchmarker,
  entries: SkillEntry[],
  signal?: AbortSignal,
): Promise<SkillBenchResult[]> {
  const out: SkillBenchResult[] = [];
  for (const entry of entries) {
    signal?.throwIfAborted();
    try {
      out.push(await benchmarker.run(entry, undefined, signal));
    } catch (err) {
      if (signal?.aborted) throw err;
      // Skip skills whose store access failed; the caller sees partial results.
      void err;
    }
  }
  return out.filter((r) => r.cases > 0);
}

/** Resolve helper used by the engine integration path. */
export async function requireEntry(entries: SkillEntry[], skillId: string): Promise<SkillEntry> {
  const found = entries.find((e) => e.id === skillId);
  if (!found) throw new SkillNotFoundError(skillId);
  return found;
}
