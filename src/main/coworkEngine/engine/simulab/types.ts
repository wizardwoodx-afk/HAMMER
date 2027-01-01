// ============================================================================
// Simulation vocabulary.
// ----------------------------------------------------------------------------
// Scenarios, runs, and analysis reports are serialization-safe values. Every
// stochastic input comes from an injected seed, every clock reading from an
// injected function, and every loop is bounded by the limits below. There are
// no side effects, no timers, and no randomness outside the seeded generators.
// ============================================================================

export type Millis = number;
export type SimSeed = number;
export type RngKind = 'mulberry32' | 'xorshift128' | 'pcg32';

export const SIM_MODULE_VERSION = '1.0.0';
export const SIM_EXPRESSION_VERSION = 1;
export const DEFAULT_RNG_KIND: RngKind = 'mulberry32';
export const RNG_KINDS: readonly RngKind[] = Object.freeze(['mulberry32', 'xorshift128', 'pcg32']);

export const SIM_LIMITS = Object.freeze({
  maxTicks: 100_000,
  maxEntities: 200,
  maxAttrsPerEntity: 60,
  maxFlows: 400,
  maxEvents: 200,
  maxMetrics: 100,
  maxHalts: 50,
  maxPolicyVariants: 12,
  maxBatchRuns: 5_000,
  maxSensitivityParams: 12,
  maxSeriesPoints: 2_000,
  maxEventLogEntries: 500,
  maxExpressionLength: 2_000,
  maxSweepSeeds: 200
} as const);

// ---------------------------------------------------------------------------
// Scenario schema
// ---------------------------------------------------------------------------

export type AttrValue = number | boolean | string;
export type AttrKind = 'number' | 'boolean' | 'string';

export interface AttrSpec {
  readonly kind: AttrKind;
  readonly initial?: AttrValue;
  readonly initialExpr?: string;
  readonly min?: number;
  readonly max?: number;
  readonly desc?: string;
}

export interface EntitySpec {
  readonly id: string;
  readonly label?: string;
  readonly kind?: string;
  readonly attrs: Readonly<Record<string, AttrSpec>>;
  readonly update?: Readonly<Record<string, string>>;
}

export interface FlowSpec {
  readonly id: string;
  readonly kind?: 'transfer';
  readonly from: string;
  readonly to: string;
  readonly sourceAttr: string;
  readonly sinkAttr: string;
  readonly rateExpr?: string;
  readonly fixedRate?: number;
  readonly capacityExpr?: string;
  readonly capacity?: number;
  readonly efficiency?: number;
  readonly jitter?: number;
  readonly allowNegativeSource?: boolean;
  readonly label?: string;
}

export interface EventSpec {
  readonly id: string;
  readonly kind: 'arrival' | 'spike' | 'schedule';
  readonly target: string;
  readonly effectExpr: string;
  readonly rateExpr?: string;
  readonly atTick?: number;
  readonly magnitudeExpr?: string;
  readonly everyExpr?: string;
  readonly maxPerTick?: number;
  readonly label?: string;
}

export type MetricStat = 'mean' | 'last' | 'first' | 'median' | 'min' | 'max' | 'p95' | 'integral';
export type MetricKind = 'gauge' | 'cumulative';

export interface MetricSpec {
  readonly id: string;
  readonly expr: string;
  readonly kind?: MetricKind;
  readonly stat?: MetricStat;
  readonly rolling?: number;
  readonly objective?: 'maximize' | 'minimize';
  readonly label?: string;
}

export interface HaltSpec {
  readonly id: string;
  readonly expr: string;
  readonly label?: string;
}

export interface PolicyVariant {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly overlay: Readonly<Record<string, number>>;
  readonly constraints?: readonly string[];
}

export interface HorizonSpec {
  readonly ticks: number;
  readonly tickLabel?: string;
  readonly tickMillis?: number;
}

export interface ScenarioDefinition {
  readonly name: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly params?: Readonly<Record<string, number>>;
  readonly entities: readonly EntitySpec[];
  readonly flows?: readonly FlowSpec[];
  readonly events?: readonly EventSpec[];
  readonly policies?: readonly PolicyVariant[];
  readonly metrics?: readonly MetricSpec[];
  readonly halts?: readonly HaltSpec[];
  readonly horizon: HorizonSpec;
  readonly seed?: SimSeed;
}

export type ValidationSeverity = 'error' | 'warning';
export interface ValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly severity: ValidationSeverity;
  readonly message: string;
}
export interface ValidationResult {
  readonly ok: boolean;
  readonly issues: readonly ValidationIssue[];
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

export type EntityStateSnapshot = Readonly<Record<string, Readonly<Record<string, AttrValue>>>>;

export interface MetricPoint { readonly tick: number; readonly value: number }

export interface MetricSummary {
  readonly id: string;
  readonly kind: MetricKind;
  readonly stat: MetricStat;
  readonly count: number;
  readonly mean: number;
  readonly median: number;
  readonly stddev: number;
  readonly min: number;
  readonly max: number;
  readonly p5: number;
  readonly p50: number;
  readonly p95: number;
  readonly first: number;
  readonly last: number;
  readonly integral: number;
  readonly rollingMean: number | null;
}

export interface EventOccurrence {
  readonly eventId: string;
  readonly tick: number;
  readonly count: number;
  readonly delta: number;
}

export interface HaltInfo { readonly haltId: string; readonly tick: number; readonly label: string }

export interface RunDiagnostics {
  readonly numericWarnings: number;
  readonly warnings: readonly string[];
}

export interface RunManifest {
  readonly moduleVersion: string;
  readonly expressionVersion: number;
  readonly scenarioHash: string;
  readonly seed: SimSeed;
  readonly params: Readonly<Record<string, number>>;
  readonly ticks: number;
  readonly rngKind: RngKind;
  readonly label: string | null;
}

export type RunStatus = 'completed' | 'halted' | 'failed' | 'cancelled';

export interface RunOutcome {
  readonly runId: string;
  readonly scenarioId: string;
  readonly seed: SimSeed;
  readonly status: RunStatus;
  readonly halt: HaltInfo | null;
  readonly ticksExecuted: number;
  readonly metrics: Readonly<Record<string, MetricSummary>>;
  readonly series: Readonly<Record<string, readonly MetricPoint[]>>;
  readonly finalState: EntityStateSnapshot;
  readonly events: readonly EventOccurrence[];
  readonly diagnostics: RunDiagnostics;
  readonly manifest: RunManifest;
  readonly startedAt: Millis;
  readonly finishedAt: Millis;
  readonly durationMs: number;
  readonly error: { readonly code: string; readonly message: string } | null;
}

// ---------------------------------------------------------------------------
// Analysis reports
// ---------------------------------------------------------------------------

export interface HistogramBucket { readonly from: number; readonly to: number; readonly count: number }

export interface Histogram {
  readonly metricId: string;
  readonly buckets: readonly HistogramBucket[];
  readonly underflow: number;
  readonly overflow: number;
  readonly min: number;
  readonly max: number;
  readonly binWidth: number;
}

export interface ConvergenceReport {
  readonly converged: boolean;
  readonly atRun: number | null;
  readonly lastDelta: number;
  readonly threshold: number;
  readonly windowSize: number;
  readonly mean: number;
}

export interface BatchRunLite {
  readonly seed: SimSeed;
  readonly status: RunStatus;
  readonly objective: number;
}

export interface MonteCarloResult {
  readonly requested: number;
  readonly executed: number;
  readonly counts: Readonly<Record<RunStatus, number>>;
  readonly aggregate: Readonly<Record<string, MetricSummary>>;
  readonly objectiveMetric: string;
  readonly objectiveStat: MetricStat;
  readonly histogram: Histogram | null;
  readonly convergence: ConvergenceReport;
  readonly perRun: readonly BatchRunLite[];
  readonly series: Readonly<Record<string, readonly MetricPoint[]>>;
  readonly baseSeed: SimSeed;
  readonly stoppedEarly: boolean;
  readonly durationMs: number;
}

export interface SensitivityParameter {
  readonly name: string;
  readonly low: number;
  readonly high: number;
}

export interface TornadoBar {
  readonly param: string;
  readonly low: number;
  readonly high: number;
  readonly lowMean: number;
  readonly highMean: number;
  readonly swing: number;
  readonly influence: number;
  readonly elasticity: number | null;
  readonly rank: number;
}

export interface SobolLiteIndex {
  readonly param: string;
  readonly firstOrder: number;
  readonly normalized: number;
  readonly rank: number;
}

export interface InteractionHint {
  readonly a: string;
  readonly b: string;
  readonly additiveExpected: number;
  readonly observed: number;
  readonly lift: number;
  readonly interacts: boolean;
}

export interface SensitivityReport {
  readonly mode: 'oat' | 'sobol-lite';
  readonly objectiveMetric: string;
  readonly baselineMean: number;
  readonly baselineStddev: number;
  readonly seedCount: number;
  readonly tornado: readonly TornadoBar[];
  readonly sobol: readonly SobolLiteIndex[] | null;
  readonly interactions: readonly InteractionHint[] | null;
  readonly runsExecuted: number;
  readonly estimator: string;
  readonly durationMs: number;
}

export interface PolicyConstraintRow {
  readonly expr: string;
  readonly passRate: number;
  readonly passed: boolean;
}

export interface PolicyVariantOutcome {
  readonly variantId: string;
  readonly name: string;
  readonly overlay: Readonly<Record<string, number>>;
  readonly objective: MetricSummary;
  readonly constraints: readonly PolicyConstraintRow[];
  readonly feasible: boolean;
  readonly runs: number;
}

export interface PairwisePolicyCompare {
  readonly a: string;
  readonly b: string;
  readonly pairedDeltaMean: number;
  readonly pairedDeltaStddev: number;
  readonly winsA: number;
  readonly winsB: number;
  readonly ties: number;
  readonly tScore: number;
  readonly confidence: number;
}

export interface PolicyRecommendation {
  readonly variantId: string | null;
  readonly name: string | null;
  readonly confidence: number;
  readonly rationale: string;
  readonly caveats: readonly string[];
}

export interface PolicyEvaluationReport {
  readonly objectiveMetric: string;
  readonly variants: readonly PolicyVariantOutcome[];
  readonly pairwise: readonly PairwisePolicyCompare[];
  readonly recommendation: PolicyRecommendation;
  readonly seeds: number;
  readonly runsExecuted: number;
  readonly durationMs: number;
}

// ---------------------------------------------------------------------------
// Digital twin and comparison
// ---------------------------------------------------------------------------

export interface TwinEntityState {
  readonly id: string;
  readonly attrs: Readonly<Record<string, AttrValue>>;
}

export interface TwinSnapshot {
  readonly name: string;
  readonly entities: readonly TwinEntityState[];
  readonly params: Readonly<Record<string, number>>;
  readonly source: 'manual' | 'loader';
}

export interface TwinAttrDiff {
  readonly attr: string;
  readonly a: AttrValue | null;
  readonly b: AttrValue | null;
  readonly absDelta: number | null;
  readonly relDelta: number | null;
  readonly changed: boolean;
}

export interface TwinEntityDiff {
  readonly id: string;
  readonly onlyInA: boolean;
  readonly onlyInB: boolean;
  readonly attrs: readonly TwinAttrDiff[];
  readonly changed: boolean;
  readonly maxAbsDrift: number;
}

export interface TwinDiff {
  readonly entities: readonly TwinEntityDiff[];
  readonly changedAttrs: number;
  readonly maxAbsDrift: number;
  readonly topEntity: string;
}

export interface TwinDriftRank {
  readonly entity: string;
  readonly maxAbsDrift: number;
  readonly changedAttrs: number;
  readonly meanRelDrift: number | null;
}

export interface TwinAttrRank {
  readonly entity: string;
  readonly attr: string;
  readonly a: AttrValue | null;
  readonly b: AttrValue | null;
  readonly absDelta: number;
  readonly relDelta: number | null;
}

export interface TwinTypeConflict {
  readonly entity: string;
  readonly attr: string;
  readonly kindA: string;
  readonly kindB: string;
}

export interface TwinAlignmentReport {
  readonly matchedEntities: number;
  readonly snapshotOnlyEntities: readonly string[];
  readonly defaultedAttrs: number;
  readonly appliedValues: number;
  readonly skippedMismatches: number;
}

export interface RegimeShift {
  readonly windowIndex: number;
  readonly atTick: number;
  readonly fromMean: number;
  readonly toMean: number;
  readonly magnitude: number;
}

export interface RegimeDetection {
  readonly metric: string;
  readonly windowSize: number;
  readonly threshold: number;
  readonly windowMeans: readonly number[];
  readonly shifts: readonly RegimeShift[];
  readonly welch: { readonly t: number; readonly df: number; readonly pValue: number } | null;
}

export interface MetricDeltaRow {
  readonly metric: string;
  readonly stat: MetricStat;
  readonly aMean: number;
  readonly bMean: number;
  readonly delta: number;
  readonly relDelta: number | null;
  readonly direction: 'flat' | 'up' | 'down';
}

export interface ComparisonReport {
  readonly kind: 'run-run' | 'batch-batch' | 'run-batch';
  readonly aLabel: string;
  readonly bLabel: string;
  readonly deltas: readonly MetricDeltaRow[];
  readonly regime: readonly RegimeDetection[];
  readonly verdict: string;
  readonly markdown: string | null;
}
