/**
 * L2 (SAGE RL layer) shared domain types.
 * Implements SAGE (arXiv:2512.17102) RL-training vocabulary: rollouts, rewards,
 * advantages, policy updates, training exports, curriculum, replay.
 * Cross-module types (Skill, Trajectory, EventBus, Result, errors) come from `rsirals-core`.
 */
import type { Skill, SkillLibraryEntry, Trajectory } from '../core/index.js';
import { EventBus } from '../core/index.js';

// ---------------------------------------------------------------------------
// Rollout task model
// ---------------------------------------------------------------------------

/** A single atomic training task presented to the agent during a rollout. */
export interface RolloutTask {
  readonly id: string;
  /** Human/LLM-readable task prompt (q in SAGE notation). */
  readonly prompt: string;
  /** Domain tag used by the curriculum scheduler (e.g. "tool-use", "coding"). */
  readonly domain: string;
  /** Difficulty in [0,1]; used by band sampling and frontier targeting. */
  readonly difficulty: number;
  /** Identifier of the verifier config applied to judge success. */
  readonly verifierId: string;
  /** Optional reference solution used by test/schema verifiers. */
  readonly reference?: {
    readonly code?: string;
    readonly tests?: string;
    readonly schema?: unknown;
    readonly answer?: string;
  };
  /** Arbitrary metadata (source dataset, license, curriculum band hint...). */
  readonly metadata: Readonly<Record<string, unknown>>;
}

/**
 * A chained task pair (q¹ → q²) per SAGE sequential rollouts: solving q²
 * plausibly requires reusing the skill distilled from q¹. Reward Eq.1 binds them.
 */
export interface ChainedTaskPair {
  readonly chainId: string;
  readonly first: RolloutTask;
  readonly second: RolloutTask;
  /** True when q² was constructed so that q¹'s skill is (near-)required. */
  readonly requiresSkillReuse: boolean;
}

// ---------------------------------------------------------------------------
// Rollout execution
// ---------------------------------------------------------------------------

/** Sampling configuration for one rollout batch. */
export interface RolloutSamplingConfig {
  /** Base temperature; groups may jitter around it for diversity. */
  temperature: number;
  topP: number;
  /** Max new tokens per assistant turn. */
  maxTokensPerTurn: number;
  /** Hard wall-clock budget per trajectory in ms. */
  timeoutMs: number;
  /** Random seed base; candidate i uses seed + i (reproducible groups). */
  seed?: number;
}

/** Budgets for a rollout campaign; enforced by RolloutEngine. */
export interface RolloutBudget {
  /** Maximum trajectories executed before aborting the campaign. */
  maxTrajectories: number;
  /** Maximum total tokens (prompt + completion) spendable. */
  maxTokens: number;
  /** Maximum wall-clock time for the whole campaign in ms. */
  maxWallClockMs: number;
}

/** System-prompt injection payload for skill-conditioned rollouts. */
export interface SkillConditioning {
  /** Skill bodies injected into the system prompt. */
  readonly skills: readonly Skill[];
  /** How the skill text is framed. */
  readonly mode: 'system-prompt' | 'fewshot-prefix';
  /** Provenance: which retrieval produced these skills (L1 retrieval id). */
  readonly retrievalId?: string;
  /** Scores per skill id; used to attribute the Eq.1 bonus. */
  readonly scores?: Readonly<Record<string, number>>;
}

/** A request for the RolloutEngine: N candidates over tasks or task chains. */
export interface RolloutRequest {
  readonly requestId: string;
  /** Candidates per prompt (G in GRPO). */
  readonly groupSize: number;
  readonly tasks: readonly RolloutTask[];
  /** When present, tasks are interpreted as chained pairs (SAGE sequential). */
  readonly chains?: readonly ChainedTaskPair[];
  readonly sampling: RolloutSamplingConfig;
  readonly budget?: RolloutBudget;
  /** Skills injected into every trajectory's prompt (skill-conditioned mode). */
  readonly conditioning?: SkillConditioning;
  /** Concurrency cap for async execution. */
  readonly maxConcurrency: number;
  /** Optional policy identity for provenance in artifacts. */
  readonly policyVersionId?: string;
}

/** One turn of an agent trajectory. */
export interface RolloutTurn {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  /** Tool call blocks (MCP-style) when role === 'assistant'. */
  readonly toolCalls?: readonly RolloutToolCall[];
  readonly toolCallId?: string;
  /** Per-token logprobs when the ModelClient exposes them (PPO export mode). */
  readonly tokenLogprobs?: readonly number[];
  /** Approximate token count of this turn. */
  readonly tokenCount: number;
}

export interface RolloutToolCall {
  readonly id: string;
  readonly name: string;
  readonly argumentsJson: string;
}

/** Status of a trajectory after execution. */
export type TrajectoryStatus =
  | 'completed'
  | 'timeout'
  | 'aborted'
  | 'model-error'
  | 'budget-exceeded'
  | 'salvaged';

/**
 * A finished (or salvaged partial) trajectory. Mirrors core `Trajectory`
 * plus L2-specific accounting fields.
 */
export interface RolloutTrajectory {
  readonly trajectoryId: string;
  readonly requestId: string;
  readonly taskId: string;
  /** Chain position when part of a SAGE sequential rollout: 1 or 2. */
  readonly chainPosition?: 1 | 2;
  readonly chainId?: string;
  /** Candidate index within its group [0, G). */
  readonly candidateIndex: number;
  readonly status: TrajectoryStatus;
  readonly turns: readonly RolloutTurn[];
  /** Final extracted answer (last assistant non-tool text). */
  readonly finalAnswer: string;
  /** Skill ids actually invoked via skill tools during execution. */
  readonly skillsUsed: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly wallClockMs: number;
  readonly finishedAt: number;
  /** Error message when status indicates failure. */
  readonly errorMessage?: string;
}

/** A GRPO candidate group: G trajectories for the same prompt. */
export interface RolloutGroup {
  readonly taskId: string;
  readonly requestId: string;
  readonly candidates: readonly RolloutTrajectory[];
  /** Chain id when the group belongs to a SAGE sequential pair. */
  readonly chainId?: string;
  /** Skills conditioned into this group's prompts, if any. */
  readonly conditioning?: SkillConditioning;
}

/** Aggregate result of a rollout campaign. */
export interface RolloutResult {
  readonly requestId: string;
  readonly groups: readonly RolloutGroup[];
  readonly chains: readonly RolloutGroup[][];
  readonly accounting: TokenAccounting;
  readonly aborted: boolean;
  readonly abortReason?: string;
  readonly stats: RolloutStats;
}

export interface RolloutStats {
  readonly trajectoriesRequested: number;
  readonly trajectoriesCompleted: number;
  readonly trajectoriesSalvaged: number;
  readonly trajectoriesFailed: number;
  readonly timeouts: number;
  readonly wallClockMs: number;
}

export interface TokenAccounting {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Token budget remaining after the campaign (negative = overspent). */
  budgetRemaining?: number;
}

// ---------------------------------------------------------------------------
// Rewards
// ---------------------------------------------------------------------------

/** Which built-in verifier family produced a score (safety iron rule #2). */
export type VerifierKind = 'unit-test' | 'schema' | 'trajectory-format' | 'task-success' | 'constraint';

/** Result of a single verifier run over a trajectory. */
export interface VerifierOutcome {
  readonly verifierId: string;
  readonly kind: VerifierKind;
  /** Binary pass/fail for verifiable rewards (r ∈ {0,1} per SAGE). */
  readonly passed: boolean;
  /** Continuous score in [0,1] for shaping (partial credit). */
  readonly score: number;
  readonly reason: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly durationMs: number;
}

/** Full breakdown of the shaped reward for one trajectory. */
export interface RewardBreakdown {
  readonly trajectoryId: string;
  /** Verifier outcomes contributing to r. */
  readonly outcomes: readonly VerifierOutcome[];
  /** Combined verifiable reward r ∈ [0,1]. */
  readonly baseReward: number;
  /** SAGE Eq.1 skill bonus 𝟏[r¹=1]·𝟏[r²=1]·b_skill(q²|q¹). */
  readonly skillBonus: number;
  /** Format reward component. */
  readonly formatReward: number;
  /** Length/step penalty component (negative). */
  readonly stepPenalty: number;
  /** Give-up penalty (-1.0) when the agent surrendered without code. */
  readonly giveUpPenalty: number;
  /** Final shaped reward R = r + bonus + format - penalties. */
  readonly totalReward: number;
  /** Detected reward-hacking flags (informational; totalReward not modified). */
  readonly hackingFlags: readonly RewardHackingFlag[];
}

export interface RewardHackingFlag {
  readonly detectorId: string;
  readonly severity: 'info' | 'warn' | 'critical';
  readonly message: string;
  readonly evidence?: Readonly<Record<string, unknown>>;
}

/** Zod-validated config for a pluggable verifier (registry entries). */
export interface VerifierConfig {
  readonly id: string;
  readonly kind: VerifierKind;
  /** Kind-specific options, validated per-kind by the registry. */
  readonly options: Readonly<Record<string, unknown>>;
  /** Weight when combining multiple verifier outcomes into baseReward. */
  readonly weight: number;
  /** Binary gate (must pass) vs soft signal. */
  readonly gating: boolean;
  enabled: boolean;
}

// ---------------------------------------------------------------------------
// Advantage estimation
// ---------------------------------------------------------------------------

export type AdvantageVariant =
  | 'grpo'
  | 'leave-one-out'
  | 'grpo-std-norm'
  | 'length-normalized'
  | 'multi-turn-discounted'
  | 'multi-turn-trailing';

export interface AdvantageConfig {
  readonly variant: AdvantageVariant;
  /** Epsilon for std normalization (avoid division by ~0). */
  readonly stdEpsilon: number;
  /** Discount γ for per-turn advantage in multi-turn GRPO. */
  readonly discountGamma: number;
  /** Length normalization exponent (0=off, 1=divide by token count). */
  readonly lengthNormExponent: number;
  /** KL reference penalty coefficient β (k3 estimator). */
  readonly klCoefficient: number;
  /** Clip range for the k3 KL estimator (protects against tiny ratios). */
  readonly klEpsilon: number;
}

/** Advantage assigned to one trajectory (sequence level). */
export interface TrajectoryAdvantage {
  readonly trajectoryId: string;
  readonly groupMean: number;
  readonly groupStd: number;
  /** Sequence-level advantage A. */
  readonly advantage: number;
  /** Length-normalized variant of A (when enabled). */
  readonly lengthNormalized: number;
  /** Token-level broadcast: same A on every token (GRPO default). */
  readonly tokenAdvantages: readonly number[];
  /** KL penalty per token against the reference policy (k3). */
  readonly klPenalties: readonly number[];
  /** Per-turn advantages for multi-turn variants. */
  readonly turnAdvantages?: readonly number[];
}

/** Advantage estimates for a whole group. */
export interface GroupAdvantage {
  readonly taskId: string;
  readonly chainId?: string;
  readonly entries: readonly TrajectoryAdvantage[];
  readonly variant: AdvantageVariant;
  readonly meanReward: number;
  readonly stdReward: number;
}

// ---------------------------------------------------------------------------
// Policy updates + training artifacts
// ---------------------------------------------------------------------------

/** Logprob triple for one token under sampling/reference/new policies. */
export interface TokenLogprobTriple {
  readonly tokenIndex: number;
  readonly logprobSampled: number;
  readonly logprobReference: number;
  readonly logprobNew: number;
}

/** Per-turn policy evaluation used by PPO-clip export math. */
export interface TurnPolicyEvaluation {
  readonly trajectoryId: string;
  readonly turnIndex: number;
  readonly tokens: readonly TokenLogprobTriple[];
  /** Old (sample-time) logprob sum for this turn. */
  readonly oldLogprob: number;
}

/** A single on-policy training step computed over sampled logprobs. */
export interface PPOStepStats {
  readonly trajectoryId: string;
  readonly ratioMean: number;
  readonly ratioMax: number;
  readonly clippedFraction: number;
  readonly policyLoss: number;
  readonly valueLoss: number;
  readonly entropyBonus: number;
  readonly totalLoss: number;
  readonly approximateKl: number;
  readonly clipped: boolean;
}

/** Prompt/adapter delta — the "gradient" we can actually apply to hosted LLMs. */
export interface PromptAdapterDelta {
  readonly deltaId: string;
  readonly kind: 'system-prompt-patch' | 'fewshot-update' | 'adapter-reference';
  /** New/revised system prompt sections. */
  readonly systemPromptPatch?: string;
  /** Few-shot exemplars to add (task → winning trajectory summary). */
  readonly fewshotAdditions?: readonly { taskId: string; exemplar: string }[];
  /** Reference to an adapter artifact (LoRA-style export handled by infra). */
  readonly adapterArtifactRef?: string;
  readonly derivedFromEpoch: number;
}

export interface PolicyUpdate {
  readonly updateId: string;
  readonly epoch: number;
  readonly promptDelta?: PromptAdapterDelta;
  /** On-policy PPO statistics when logprobs were available. */
  readonly ppoStats?: readonly PPOStepStats[];
  /** DPO-style preference pairs exported this epoch. */
  readonly dpoPairs: readonly DPOPair[];
  /** SFT winning trajectories exported this epoch. */
  readonly sftExamples: readonly SFTExample[];
  readonly groupAdvantages: readonly GroupAdvantage[];
  readonly metrics: EpochMetrics;
  readonly createdAt: number;
}

// Training export artifacts -------------------------------------------------

export interface DPOPair {
  readonly pairId: string;
  readonly taskId: string;
  readonly prompt: string;
  /** Chosen trajectory turns (winner). */
  readonly chosen: readonly RolloutTurn[];
  /** Rejected trajectory turns (loser, from the same group). */
  readonly rejected: readonly RolloutTurn[];
  readonly chosenReward: number;
  readonly rejectedReward: number;
  /** Reference logprobs if available (for explicit β-DPO exports). */
  readonly referenceLogprobChosen?: number;
  readonly referenceLogprobRejected?: number;
  readonly source: 'rejection-sampling' | 'group-contrast';
}

export interface SFTExample {
  readonly exampleId: string;
  readonly taskId: string;
  readonly turns: readonly RolloutTurn[];
  readonly reward: number;
  readonly skillsUsed: readonly string[];
}

export interface ExportManifestEntry {
  readonly path: string;
  readonly kind: 'dpo-jsonl' | 'sft-jsonl' | 'checkpoint' | 'metrics';
  readonly records: number;
  readonly bytes: number;
  readonly sha256: string;
  readonly createdAt: number;
}

export interface EpochMetrics {
  readonly epoch: number;
  readonly meanReward: number;
  readonly stdReward: number;
  readonly successRate: number;
  readonly skillReuseRate: number;
  readonly meanSkillBonus: number;
  readonly meanAdvantage: number;
  readonly klDrift: number;
  readonly meanTotalTokens: number;
  readonly hackingFlagCount: number;
  readonly dpoPairsExported: number;
  readonly sftExamplesExported: number;
  readonly trajectoriesConsumed: number;
  readonly rewardCurve: readonly { step: number; mean: number }[];
}

// ---------------------------------------------------------------------------
// Trainer configuration
// ---------------------------------------------------------------------------

export interface TrainingLoopConfig {
  readonly maxEpochs: number;
  readonly groupSize: number;
  readonly rolloutsPerEpoch: number;
  readonly evalEveryNEpochs: number;
  readonly evalTaskIds: readonly string[];
  readonly advantage: AdvantageConfig;
  readonly ppoClipEpsilon: number;
  readonly ppoClipEpsilonLow?: number;
  readonly valueLossCoefficient: number;
  readonly entropyBonusCoefficient: number;
  /** Target approximate KL above which the epoch is flagged/clipped. */
  readonly targetKl: number;
  readonly earlyStop: EarlyStoppingConfig;
  readonly export: ExportConfig;
  readonly checkpoint: CheckpointConfig;
}

export interface EarlyStoppingConfig {
  enabled: boolean;
  /** Consecutive evals without improvement before stopping. */
  patience: number;
  /** Minimum absolute eval-success-rate improvement to reset patience. */
  minDelta: number;
}

export interface ExportConfig {
  readonly directory: string;
  /** Winning-trajectory reward threshold for SFT export. */
  readonly sftMinReward: number;
  /** Min reward gap (chosen − rejected) for a DPO pair. */
  readonly dpoMinGap: number;
  /** Rejection-sampling round count when building pairs. */
  readonly rejectionSamplingRounds: number;
  /** Max pairs per epoch. */
  readonly maxPairsPerEpoch: number;
}

export interface CheckpointConfig {
  readonly directory: string;
  readonly everyNEpochs: number;
  readonly keepLast: number;
}

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------

export interface ReplayEntry {
  readonly entryId: string;
  readonly trajectory: RolloutTrajectory;
  readonly reward: number;
  readonly advantage: number;
  readonly taskId: string;
  readonly epoch: number;
  readonly insertedAt: number;
  /** TD-error-like priority; overridable by the curation filters. */
  priority: number;
  /** Decayed over time so replay doesn't chase stale policies. */
  staleness: number;
}

export interface ReplayConfig {
  readonly capacity: number;
  /** α: priority exponent. */
  readonly alpha: number;
  /** β: importance-sampling exponent, annealed to 1. */
  readonly betaStart: number;
  readonly betaAnnealSteps: number;
  /** Trajectories older than this many epochs are evicted first. */
  readonly maxAgeEpochs: number;
}

export interface ReplaySample {
  readonly entries: readonly ReplayEntry[];
  /** 1/max(N·Pᵢ)^β per entry (PER importance weights). */
  readonly importanceWeights: readonly number[];
}

export interface CurationFilter {
  readonly id: string;
  /** Returns true to KEEP the entry. */
  readonly predicate: (entry: ReplayEntry) => boolean;
  readonly description: string;
}

// ---------------------------------------------------------------------------
// Curriculum
// ---------------------------------------------------------------------------

export interface CurriculumConfig {
  /** Success-rate bands; tasks are sampled from the band whose observed
   *  success rate is closest to the target band (survey arXiv:2607.13104). */
  readonly bands: readonly { lower: number; upper: number; weight: number }[];
  /** Prefer tasks near the frontier: success ≈ frontierTarget. */
  readonly frontierTarget: number;
  readonly frontierWeight: number;
  readonly explorationWeight: number;
  /** Success-rate EMA smoothing factor per task. */
  readonly successEmaAlpha: number;
  /** Re-sample a task at most this often before rotating. */
  readonly maxRepeatsPerTask: number;
}

export interface TaskStats {
  readonly taskId: string;
  readonly domain: string;
  readonly difficulty: number;
  /** EMA of success rate in [0,1]. */
  successRate: number;
  attempts: number;
  repeats: number;
  lastSampledAt: number;
}

export interface CurriculumDecision {
  readonly taskId: string;
  readonly reason: 'band' | 'frontier' | 'exploration' | 'rotation';
  readonly score: number;
}

// ---------------------------------------------------------------------------
// Ports (implemented by infra / consumed from core)
// ---------------------------------------------------------------------------

/**
 * Minimal ModelClient port the RL layer programs against. Implemented by
 * `infra/model-client`; declared here so L2 never imports infra directly.
 */
export interface RLModelClient {
  /** Run one assistant turn given full conversation history. */
  complete(
    turns: readonly RolloutTurn[],
    opts: { temperature: number; topP: number; maxTokens: number; seed?: number },
    signal?: AbortSignal,
  ): Promise<{ content: string; toolCalls?: readonly RolloutToolCall[]; logprobs?: readonly number[]; promptTokens: number; completionTokens: number }>;
  /** Optional reference-policy logprob scoring (PPO export mode). */
  scoreLogprobs?(
    turns: readonly RolloutTurn[],
    targetTurnIndex: number,
    signal?: AbortSignal,
  ): Promise<readonly number[]>;
}

/**
 * Skill library port (implemented by L1). The RL layer reads skills for
 * conditioning and reports reuse outcomes back for Eq.1 bookkeeping.
 */
export interface RLSkillLibraryPort {
  retrieve(query: string, k: number, signal?: AbortSignal): Promise<readonly SkillLibraryEntry[]>;
  getSkill(id: string): Promise<Skill | undefined>;
  recordUsage(skillId: string, trajectoryId: string, success: boolean): Promise<void>;
}

/**
 * Tool-executor port for rollout agent loops (MCP-style). Implemented by
 * infra/mcp-tools or a sandboxed eval harness; L2 only depends on this port.
 */
export interface RolloutToolExecutor {
  list(): readonly { name: string; description: string; inputSchema: unknown }[];
  execute(call: RolloutToolCall, signal?: AbortSignal): Promise<{ content: string; isError: boolean }>;
}

export interface RLContext {
  readonly model: RLModelClient;
  readonly skills: RLSkillLibraryPort;
  readonly events: EventBus;
  /** Deterministic RNG factory for reproducible sampling. */
  rng(seed?: number): () => number;
}

// Skill re-export keeps `import type { Skill }` single-sourced for consumers.
// EventBus is re-exported as a *value* so tests/agents can `new EventBus()`.
export type { Skill, SkillLibraryEntry, Trajectory };
export { EventBus };

// Convenience re-exports: schemas + shaped-chain types under the shared facade.
export type { ChainRewardInput } from './rewards/reward-shaper.js';
export type {
  VerifierConfigInput,
  TrainingLoopConfigInput,
  RolloutRequestInput,
  CurriculumConfigInput,
  ReplayConfigInput,
} from './schemas.js';
