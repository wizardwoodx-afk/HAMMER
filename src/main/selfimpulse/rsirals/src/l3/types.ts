// L3 shared domain types: teams, workflows (MASS genomes), curation,
// distillation artifacts, SKILL-KD skills. Zod schemas live in schemas.ts.

import type { TaskId, Trajectory, Outcome, AgentRoleName } from './base.js';

// ---------- Team layer (MASS arXiv:2610.12176) ----------

export type TeamTopologyKind = 'star' | 'chain' | 'debate' | 'hierarchical' | 'custom';

export interface RoleSpec {
  readonly name: AgentRoleName;
  readonly systemPrompt: string;
  readonly maxOutputTokens: number;
  readonly temperature?: number;
  /** Roles this role may address; '*' = all teammates. */
  readonly canMessage: readonly string[] | '*';
}

export type TopologyEdges = ReadonlyArray<{ readonly from: string; readonly to: string }>;

export interface TeamTopology {
  readonly kind: TeamTopologyKind;
  readonly roles: readonly RoleSpec[];
  readonly edges: TopologyEdges;
  /** Ordered roles whose final message is summed into the team answer. */
  readonly answerRoles: readonly string[];
  /** Optional per-role prompt templates (MASS workflow genomes). */
  readonly templates?: readonly PromptTemplate[];
}

export interface TeamMessage {
  readonly id: string;
  readonly from: AgentRoleName;
  readonly to: AgentRoleName | 'bus';
  readonly kind: 'task' | 'plan' | 'draft' | 'critique' | 'synthesis' | 'answer' | 'system';
  readonly content: string;
  readonly round: number;
  readonly tokens: number;
  readonly at: number;
}

export interface TeamMessageBudget {
  readonly maxMessages: number;
  readonly maxRounds: number;
  readonly maxTokens: number;
}

export interface TeamRolloutResult {
  readonly taskId: TaskId;
  readonly teamId: string;
  readonly workflowId: string;
  readonly messages: readonly TeamMessage[];
  readonly answer: string;
  readonly outcome: Outcome;
  readonly tokensSpent: number;
  readonly durationMs: number;
  readonly truncatedReason?: 'rounds' | 'messages' | 'tokens' | 'aborted';
}

// ---------- Workflow search (MASS evolutionary search) ----------

export interface PromptTemplate {
  readonly id: string;
  readonly role: AgentRoleName;
  readonly template: string; // supports {task}, {history}, {scratchpad} slots
  readonly source?: 'seed' | 'mutation' | 'crossover';
}

export interface WorkflowGenome {
  readonly id: string;
  readonly topology: TeamTopologyKind;
  readonly roles: readonly RoleSpec[];
  readonly edges: TopologyEdges;
  readonly answerRoles: readonly string[];
  readonly templates: readonly PromptTemplate[];
  readonly lineage: readonly string[]; // parent genome ids
  readonly generation: number;
}

export interface WorkflowEvaluation {
  readonly genomeId: string;
  readonly score: number; // mean task score 0..1
  readonly tokensPerTask: number;
  /** MASS efficiency framing: score per 1k tokens; target 1.2-1.6x baseline. */
  readonly scorePerKiloToken: number;
  readonly taskScores: readonly number[];
  readonly evaluatedAt: number;
}

export interface ScoredGenome {
  readonly genome: WorkflowGenome;
  readonly evaluation: WorkflowEvaluation;
  /** Composite fitness: score * efficiency ratio vs baseline (1.0 = baseline). */
  readonly fitness: number;
}

export interface SearchConfig {
  readonly generations: number;
  readonly populationSize: number;
  readonly eliteK: number;
  readonly tournamentSize: number;
  readonly mutationRate: number;
  readonly crossoverRate: number;
  readonly baselineEfficiency: number;
  readonly targetEfficiencyRatio: [number, number]; // e.g. [1.2, 1.6]
}

// ---------- Curation ----------

export interface CurationFilterResult {
  readonly trajectory: Trajectory;
  readonly passed: boolean;
  readonly reasons: readonly string[];
}

export interface ContrastivePair {
  readonly id: string;
  readonly taskId: TaskId;
  readonly positive: Trajectory;
  readonly negative: Trajectory;
  readonly margin: number; // quality gap positive - negative
  readonly rationale: string;
}

export interface DifficultyBucket {
  readonly difficulty: 'easy' | 'medium' | 'hard';
  readonly trajectories: readonly Trajectory[];
}

export interface CurationStats {
  readonly input: number;
  readonly passedFilters: number;
  readonly deduped: number;
  readonly stratified: number;
  readonly selected: number;
  readonly pairs: number;
}

export interface CurationResult {
  readonly winners: readonly Trajectory[];
  readonly rejected: readonly CurationFilterResult[];
  readonly pairs: readonly ContrastivePair[];
  readonly buckets: readonly DifficultyBucket[];
  readonly stats: CurationStats;
}

// ---------- Distillation ----------

export interface SftExample {
  readonly prompt: string;
  readonly completion: string;
  readonly system?: string;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

export interface DpoPair {
  readonly prompt: string;
  readonly chosen: string;
  readonly rejected: string;
  readonly margin: number;
  readonly taskId: TaskId;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

export interface GuidancePack {
  readonly id: string;
  readonly taskId: TaskId;
  readonly domain?: string;
  readonly principles: readonly string[];
  readonly pitfalls: readonly string[];
  readonly exemplarSketch: string;
  readonly sourceTrajectoryIds: readonly string[];
  readonly tokens: number;
}

export interface ExportManifest {
  readonly artifact: string;
  readonly kind: 'sft' | 'dpo' | 'guidance' | 'skills';
  readonly count: number;
  readonly sha256: string;
  readonly bytes: number;
  readonly createdAt: number;
}

export interface DistillStageResult {
  readonly stage: string;
  readonly status: 'ok' | 'skipped' | 'failed';
  readonly attempts: number;
  readonly artifacts: readonly ExportManifest[];
  readonly detail?: string;
}

export interface AcceptanceDecision {
  readonly accepted: boolean;
  readonly baselineScore: number;
  readonly candidateScore: number;
  readonly delta: number;
  readonly reason: string;
}

export interface DistillJobOptions {
  readonly minImprovement: number; // acceptance gate margin
  readonly maxRetriesPerStage: number;
  readonly sftMinCount: number;
  readonly dpoMinCount: number;
}

// ---------- SKILL-KD (arXiv:2607.28048) ----------

export interface SkillCandidate {
  readonly id: string;
  readonly name: string;
  readonly instruction: string;
  readonly domain?: string;
  readonly clusterSize: number;
  readonly evidence: {
    readonly trajectoryIds: readonly string[];
    readonly positiveExample: string;
    readonly negativeCounterExample?: string;
    readonly contrastiveRationale: string;
    readonly meanQuality: number;
  };
}

export interface SkillKdOptions {
  readonly minClusterSize: number;
  readonly maxSkills: number;
  readonly similarityThreshold: number;
}
