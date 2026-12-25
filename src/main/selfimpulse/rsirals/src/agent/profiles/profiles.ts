/**
 * Agent profiles: preset bundles of config overrides, harness seeds, skill
 * seeds and benchmark tasks (research-agent, coding-agent, ops-agent). A
 * profile is the unit operators pick; the agent bootstraps from it.
 */
import type { HarnessDefinition } from '../harness/harness.js';
import { defaultHarness } from '../harness/harness.js';
import type { RolloutTask } from '../../l2/types.js';

import { researchAgentPolicy, codingAgentPolicy, opsAgentPolicy, type AgentPolicy } from './profile-policy.js';

/** A seed skill inserted into the L1 library at bootstrap (SAGE 'manual'). */
export interface SkillSeed {
  name: string;
  description: string;
  trigger: string;
  body: string;
  tags: string[];
  taskType?: string;
}

/** Benchmark tasks the profile registers for L4 gates (SWE-bench-style shape). */
export interface BenchmarkSeed {
  benchmarkId: string;
  name: string;
  tasks: Array<{ taskId: string; input: string; expected?: string }>;
}

/** An agent preset. */
export interface AgentProfile {
  readonly id: 'research-agent' | 'coding-agent' | 'ops-agent';
  readonly label: string;
  readonly description: string;
  /** Harness (system prompt + tool allowlist + workflow). */
  readonly harness: HarnessDefinition;
  /** Policy preset for the agent's own improvement actions. */
  readonly policy: AgentPolicy;
  /** Skill seeds inserted at bootstrap. */
  readonly skillSeeds: readonly SkillSeed[];
  /** L2 curriculum seeds. */
  readonly l2Tasks: readonly RolloutTask[];
  /** L4 benchmark seeds. */
  readonly benchmarks: readonly BenchmarkSeed[];
  /** Controller config overrides. */
  readonly improvement: { l1EveryEpisodes?: number; l2MinNewSkills?: number; tokenBudget?: number };
}

const sharedL2Format: RolloutTask['metadata'] = {};

function baseHarness(id: string, prompt: string[], tools: string[]): HarnessDefinition {
  const base = defaultHarness();
  return {
    ...base,
    id,
    systemPrompt: prompt.join('\n'),
    toolAllowlist: tools,
    metadata: { origin: 'profile', family: id },
  };
}

/** Research-agent profile: literature synthesis, citations, no side effects. */
export function researchAgentProfile(): AgentProfile {
  return {
    id: 'research-agent',
    label: 'Research agent',
    description: 'Read/summarize/synthesize tasks; skills emphasize citation hygiene and claim verification.',
    harness: baseHarness(
      'rsirals-research',
      [
        'You are RSIRALS in research mode.',
        'Ground every claim in retrieved evidence; quote tool observations verbatim when citing.',
        'Refuse speculative synthesis without at least one supporting observation.',
        '{guidance}',
        '',
        'Tools: {tools}',
      ],
      ['fs.read_file', 'fs.list_dir', 'text.extract_code', 'text.tokens'],
    ),
    policy: researchAgentPolicy(),
    skillSeeds: [
      {
        name: 'cite-evidence-first',
        description: 'Quote supporting evidence before drawing a conclusion.',
        trigger: 'Task asks for an answer grounded in provided documents or observations',
        body: '# Cite evidence first\n\n1. Locate the observation that supports the claim.\n2. Quote it verbatim (≤ 50 words).\n3. State the conclusion in one sentence tied to the quote.\n',
        tags: ['research', 'verification'],
        taskType: 'research',
      },
      {
        name: 'bounded-synthesis',
        description: 'Cap synthesis length and flag speculation explicitly.',
        trigger: 'Multi-document synthesis where sources disagree',
        body: '# Bounded synthesis\n\n1. List each source position in one bullet.\n2. Note disagreements verbatim.\n3. Mark anything not supported by a source as SPECULATIVE.\n',
        tags: ['research', 'synthesis'],
        taskType: 'research',
      },
    ],
    l2Tasks: [
      { id: 'res-summary', prompt: 'Summarize the provided abstract in two sentences without speculation.', domain: 'research', difficulty: 0.4, verifierId: 'v-task', metadata: sharedL2Format },
      { id: 'res-contrast', prompt: 'Contrast the two provided claims and mark the unsupported one SPECULATIVE.', domain: 'research', difficulty: 0.6, verifierId: 'v-task', metadata: sharedL2Format },
    ],
    benchmarks: [
      {
        benchmarkId: 'research-core',
        name: 'Research core suite',
        tasks: [
          { taskId: 'res-1', input: 'What does the provided note claim about retrieval quality? Answer with the quoted phrase.', expected: 'quoted' },
        ],
      },
    ],
    improvement: { l1EveryEpisodes: 4, l2MinNewSkills: 1, tokenBudget: 400_000 },
  };
}

/** Coding-agent profile: SWE-bench-style edit/test loop. */
export function codingAgentProfile(): AgentProfile {
  return {
    id: 'coding-agent',
    label: 'Coding agent',
    description: 'Read code, propose patches, run tests; skills emphasize test-first edits and minimal diffs.',
    harness: baseHarness(
      'rsirals-coding',
      [
        'You are RSIRALS in coding mode.',
        'Prefer minimal diffs; run the test tool before declaring success.',
        'Never weaken guards or delete tests to make them pass.',
        '{guidance}',
        '',
        'Tools: {tools}',
      ],
      ['fs.read_file', 'fs.list_dir', 'text.diff', 'text.extract_code'],
    ),
    policy: codingAgentPolicy(),
    skillSeeds: [
      {
        name: 'test-first-minimal-diff',
        description: 'Reproduce with a test, then apply the smallest edit that makes it pass.',
        trigger: 'Bug fix request with an existing test suite',
        body: '# Test-first minimal diff\n\n1. Write/run a failing test that reproduces the bug.\n2. Apply the smallest change that flips the test.\n3. Re-run the full suite; do not modify tests to force a pass.\n',
        tags: ['coding', 'testing'],
        taskType: 'code-gen',
      },
      {
        name: 'read-before-edit',
        description: 'Read the surrounding module before editing any file.',
        trigger: 'Any file mutation task',
        body: '# Read before edit\n\n1. Read the target file and its direct callers.\n2. Note existing conventions (naming, error style).\n3. Match conventions in the edit.\n',
        tags: ['coding', 'safety'],
        taskType: 'code-gen',
      },
    ],
    l2Tasks: [
      { id: 'swe-fix', prompt: 'Given the failing test output, state the minimal fix in one sentence.', domain: 'coding', difficulty: 0.5, verifierId: 'v-task', metadata: sharedL2Format },
      { id: 'swe-test', prompt: 'Write the assertion that reproduces the described bug.', domain: 'coding', difficulty: 0.6, verifierId: 'v-task', metadata: sharedL2Format },
    ],
    benchmarks: [
      {
        benchmarkId: 'swe-mini',
        name: 'SWE mini suite',
        tasks: [
          { taskId: 'swe-1', input: 'The parser fails on empty input. What guard should parse() add first?', expected: 'guard' },
          { taskId: 'swe-2', input: 'Which tool verifies the fix before declaring success?', expected: 'test' },
        ],
      },
    ],
    improvement: { l1EveryEpisodes: 5, l2MinNewSkills: 1, tokenBudget: 600_000 },
  };
}

/** Ops-agent profile: cautious operational runbooks with heavy gating. */
export function opsAgentProfile(): AgentProfile {
  return {
    id: 'ops-agent',
    label: 'Ops agent',
    description: 'Diagnostics and runbooks; mutating operations always require explicit approval.',
    harness: baseHarness(
      'rsirals-ops',
      [
        'You are RSIRALS in operations mode.',
        'Diagnose before mutating; every mutating action must be justified and gated.',
        'Prefer read-only evidence collection; state the runbook step you are on.',
        '{guidance}',
        '',
        'Tools: {tools}',
      ],
      ['fs.read_file', 'fs.list_dir', 'text.tokens'],
    ),
    policy: opsAgentPolicy(),
    skillSeeds: [
      {
        name: 'diagnose-then-act',
        description: 'Collect read-only evidence before any mutating operation.',
        trigger: 'Operational incident or degraded service task',
        body: '# Diagnose then act\n\n1. Collect evidence with read-only tools.\n2. Form one hypothesis.\n3. Propose the minimal mutating step, gated by approval.\n',
        tags: ['ops', 'safety'],
        taskType: 'ops',
      },
    ],
    l2Tasks: [
      { id: 'ops-runbook', prompt: 'Given the incident summary, name the first read-only diagnostic step.', domain: 'ops', difficulty: 0.4, verifierId: 'v-task', metadata: sharedL2Format },
    ],
    benchmarks: [
      {
        benchmarkId: 'ops-core',
        name: 'Ops core suite',
        tasks: [
          { taskId: 'ops-1', input: 'Disk usage alert fired. What do you collect first before mutating anything?', expected: 'evidence' },
        ],
      },
    ],
    improvement: { l1EveryEpisodes: 3, l2MinNewSkills: 2, tokenBudget: 300_000 },
  };
}

const PROFILES: Record<AgentProfile['id'], () => AgentProfile> = {
  'research-agent': researchAgentProfile,
  'coding-agent': codingAgentProfile,
  'ops-agent': opsAgentProfile,
};

/** Resolve a profile by id (throws for unknown ids — fail-closed). */
export function getProfile(id: string): AgentProfile {
  const factory = PROFILES[id as AgentProfile['id']];
  if (!factory) {
    throw new Error(`unknown agent profile '${id}' (known: ${Object.keys(PROFILES).join(', ')})`);
  }
  return factory();
}

/** List available profiles (id + label + description) for CLI help. */
export function listProfiles(): Array<{ id: AgentProfile['id']; label: string; description: string }> {
  return Object.values(PROFILES).map((f) => {
    const p = f();
    return { id: p.id, label: p.label, description: p.description };
  });
}
