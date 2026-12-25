/**
 * triggers/packs/ml-ops.ts — The ML Ops pack.
 *
 * Model-lifecycle automation: production drift triage against baseline
 * bands, eval-suite regression gates with rollback proof, inference
 * latency and cost containment, dataset-version hygiene before training
 * pipelines ingest a new cut, and feature freshness recovery. The pack
 * treats model quality the way the SRE packs treat uptime — drift gets
 * investigated before it becomes an incident, regressions get verified
 * before the release train moves, and poisoned data gets quarantined
 * before it bakes into model weights.
 *
 * Event family payload contracts (full schema on every record):
 *
 *   custom.model.drift ::
 *     { model, dataset, driftScore, baseline, metric, window,
 *       baselineAgeDays, modelStage ('production'|'canary'|'shadow'),
 *       ownerTeam, title }
 *   custom.model.regression ::
 *     { model, evalSuite, regressionPct, baseline, cases: string[],
 *       ownerTeam, title }
 *   custom.inference.timeout ::
 *     { model, endpoint, p99Ms, budgetMs, p50Ms, region, runbook,
 *       ownerTeam, title }
 *   custom.dataset.versioned ::
 *     { dataset, version, rows, schemaHash, prevRows,
 *       modelCardCurrent: boolean, downstreamModels, ownerTeam, title }
 *   custom.inference.cost_spike ::
 *     { model, hourlyCost, baselineCost, region, gpuHours, costPolicy,
 *       ownerTeam, title }
 *   custom.feature.freshness ::
 *     { feature, lagMinutes, slaMinutes, pipeline, downstreamModels,
 *       ownerTeam, title }
 *
 * Stance: severe drift (0.4+) gets a deep investigation and canaries
 * showing any drift fail their promotion gate; regressions above five
 * percent get acceptance audits and, when two-plus case groups fail, a
 * rollback harness; p99 at 1.5x budget runs the latency runbook while
 * in-budget stragglers get profiled instead of scaled; row-count
 * collapse quarantines at P0 before training eats the truncated cut;
 * cost at 2x baseline and features past SLA get contained and backfilled
 * the same hour. A 03:00 eval-suite sweep and a Monday retraining scan
 * cover the slow-burn hygiene on the clock.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the ml-ops domain. */
export const mlOpsPack: TriggerPack = {
  packId: 'ml-ops',
  name: 'ML Ops Pack',
  description:
    'Model-lifecycle automation over drift, eval regressions, serving latency, inference cost, '
    + 'dataset-version hygiene and feature freshness: severe drift gets a deep investigation, '
    + 'canary promotions fail closed, regressions above five percent get acceptance audits with '
    + 'rollback harnesses, poisoned dataset cuts quarantine before training ingests them, and a '
    + 'nightly eval sweep plus a weekly retraining scan keep the slow-burn hygiene honest.',
  domain: 'ml-platform',
  tags: ['ml-ops', 'model-drift', 'eval-regression', 'inference-serving', 'cost-control', 'feature-freshness'],
  rules: [
    {
      name: 'mlops-drift-severity-investigation',
      description:
        'A population drift above 0.4 means the world the model learned no longer exists; the '
        + 'deep researcher runs the full causal investigation — which segment moved, whether the '
        + 'baseline is comparable, and what retraining window the fix needs — before anyone ships '
        + 'on top of it.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.model.drift', tenantId: 'tenant-default' } },
      condition: 'event.payload.driftScore > 0.4',
      render: {
        templateSlug: 'deep-researcher',
        overrides: [
          { path: 'model.temperature', value: 0.2 },
          { path: 'quotas.maxLifetimeMs', value: 10_800_000 },
        ],
        instructionTemplate:
          'Severe drift on {{event.payload.model}}: {{event.payload.driftScore}} '
          + '{{event.payload.metric}} over a {{event.payload.window}} window on dataset '
          + '{{event.payload.dataset}} (baseline {{event.payload.baseline}}). Investigate the '
          + 'shift end to end: which population segment moved, whether upstream feature pipelines '
          + 'changed first, and whether the drift is real or an artifact of the reference window.',
        contextPaths: { mission: 'event.payload.title', time_box: 'event.payload.window' },
        successCriteria: [
          'The drifted population segment behind {{event.payload.model}} is named with before/after distributions.',
          'A retrain-or-adjust recommendation is recorded with the evidence that rules out a baseline artifact.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 4, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-drift-early-watch',
      description:
        'Drift in the 0.2–0.4 band is tomorrow\'s incident, not today\'s: the analyst quantifies '
        + 'the trend and the affected slice so the team decides deliberately whether to retrain '
        + 'now or watch one more window.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.model.drift', tenantId: 'tenant-default' } },
      condition: 'event.payload.driftScore >= 0.2 and event.payload.driftScore <= 0.4',
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.3 }],
        instructionTemplate:
          'Moderate drift on {{event.payload.model}}: {{event.payload.driftScore}} '
          + '{{event.payload.metric}} over a {{event.payload.window}} window. Size the drift: '
          + 'which features carry it, whether the trend is monotone across recent windows, and '
          + 'the business slice already scoring differently against baseline {{event.payload.baseline}}.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.dataset' },
        successCriteria: [
          'The drifting features of {{event.payload.model}} are ranked by contribution.',
          'A watch-or-retrain verdict is posted with the next checkpoint window named.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-stale-baseline-recut',
      description:
        'Drift measured against a 90-day-old baseline mostly measures the passage of time; the '
        + 'planner schedules the baseline re-cut and the re-score of the drift history so the '
        + 'monitors measure the model, not the calendar.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.model.drift', tenantId: 'tenant-default' } },
      condition: 'event.payload.baselineAgeDays >= 90',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Model {{event.payload.model}} is being judged against baseline {{event.payload.baseline}}, '
          + 'now {{event.payload.baselineAgeDays}} days old (current drift reading '
          + '{{event.payload.driftScore}}). Plan the re-cut: which window defines the new '
          + 'reference, who signs it off, and how the drift history for {{event.payload.dataset}} '
          + 'is re-scored after the swap.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.ownerTeam' },
        successCriteria: [
          'A new baseline window for {{event.payload.model}} is proposed with an owner and a cutoff.',
          'The re-score plan states what happens to open drift alerts during the swap.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 2, maxActiveAgents: 2, maxPending: 2 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-canary-drift-hold',
      description:
        'A canary showing 0.2-plus drift on live traffic has failed its promotion gate; the '
        + 'verifier re-runs the gate against the canary\'s live numbers and holds the rollout '
        + 'until they pass or the candidate is withdrawn.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.model.drift', tenantId: 'tenant-default' } },
      condition: "event.payload.modelStage == 'canary' and event.payload.driftScore >= 0.2",
      render: {
        templateSlug: 'qa-verifier',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Canary {{event.payload.model}} is drifting at {{event.payload.driftScore}} '
          + '{{event.payload.metric}} against {{event.payload.baseline}} while in promotion. '
          + 'Verify the gate: re-check the canary\'s live metrics, confirm the drift is not a '
          + 'traffic-mix artifact, and record the promote-or-hold decision with the exact '
          + 'criteria used.',
        contextPaths: { mission: 'event.payload.title', acceptance_criteria: 'event.payload.baseline' },
        successCriteria: [
          'The promotion gate for {{event.payload.model}} is re-evaluated with live canary numbers.',
          'A promote, hold or withdraw decision is recorded with the deciding evidence.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-regression-acceptance-audit',
      description:
        'An eval suite regressing more than five percent is a shipped-quality decision, not a '
        + 'metric: the verifier reproduces the failing cases, separates real regressions from '
        + 'harness noise, and gives the ship-or-rollback verdict the release train waits on.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.model.regression', tenantId: 'tenant-default' } },
      condition: 'event.payload.regressionPct > 5',
      render: {
        templateSlug: 'qa-verifier',
        overrides: [],
        instructionTemplate:
          'Eval suite {{event.payload.evalSuite}} on {{event.payload.model}} regressed '
          + '{{event.payload.regressionPct}}% against baseline {{event.payload.baseline}}. Audit '
          + 'the acceptance: reproduce the failing cases ({{event.payload.cases}}), separate real '
          + 'model regressions from eval-harness noise, and record the ship-or-rollback verdict '
          + 'before the next deploy window.',
        contextPaths: { mission: 'event.payload.title', acceptance_criteria: 'event.payload.evalSuite' },
        successCriteria: [
          'Every failing case in {{event.payload.evalSuite}} is reproduced or refuted with evidence.',
          'A ship-or-rollback verdict for {{event.payload.model}} is recorded with owners named.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-regression-rollback-harness',
      description:
        'When two-plus case groups regress at once, the rollback itself needs proof: the test '
        + 'engineer builds the before/after harness over the failing groups so the revert can be '
        + 'verified, not just executed.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.model.regression', tenantId: 'tenant-default' } },
      condition: 'event.payload.regressionPct > 5 and len(event.payload.cases) >= 2',
      render: {
        templateSlug: 'test-engineer',
        overrides: [],
        instructionTemplate:
          'Suite {{event.payload.evalSuite}} regressed {{event.payload.regressionPct}}% across '
          + '{{event.payload.cases}} on {{event.payload.model}}. Build the rollback verification '
          + 'harness: per-group before/after comparisons pinned to baseline {{event.payload.baseline}}, '
          + 'plus the guard tests that fail loudly if the same regression pattern returns.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.evalSuite' },
        successCriteria: [
          'A before/after harness covering every case group in {{event.payload.cases}} exists and runs green on the old model.',
          'Guard tests for the regression pattern are committed with the rollback plan.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-inference-latency-escalation',
      description:
        'A p99 at 1.5-times the serving budget breaks every client timeout above it; the ops '
        + 'runner executes the latency runbook — shed batch traffic, scale the pool, roll back '
        + 'the slow build — in that order.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.inference.timeout', tenantId: 'tenant-default' } },
      condition: 'event.payload.p99Ms > event.payload.budgetMs * 1.5',
      render: {
        templateSlug: 'ops-runner',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Endpoint {{event.payload.endpoint}} (model {{event.payload.model}}, region '
          + '{{event.payload.region}}) is at {{event.payload.p99Ms}}ms p99 against a '
          + '{{event.payload.budgetMs}}ms budget. Execute {{event.payload.runbook}} now: shed '
          + 'low-priority traffic, scale the serving pool, and verify the p99 curve bends before '
          + 'the next client timeout wave.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'The p99 for {{event.payload.endpoint}} is back under {{event.payload.budgetMs}}ms or a rollback is in flight.',
          'Each runbook step of {{event.payload.runbook}} is logged with its completion time.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-latency-tail-watch',
      description:
        'A p99 inside budget but eight-plus times the p50 is a straggler problem, not a capacity '
        + 'one: the analyst profiles the tail — cold starts, lock contention, one slow shard — '
        + 'before the team buys GPUs for a software bug.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.inference.timeout', tenantId: 'tenant-default' } },
      condition: 'event.payload.p99Ms <= event.payload.budgetMs and event.payload.p99Ms >= event.payload.p50Ms * 8',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Tail latency on {{event.payload.endpoint}}: p99 {{event.payload.p99Ms}}ms against p50 '
          + '{{event.payload.p50Ms}}ms — a straggler shape while staying inside the '
          + '{{event.payload.budgetMs}}ms budget. Profile the tail: which requests compose it, '
          + 'whether cold starts or queue jumps explain it, and the cheapest fix that flattens '
          + 'the distribution.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.endpoint' },
        successCriteria: [
          'The request classes composing the {{event.payload.endpoint}} tail are named with shares.',
          'A straggler cause (cold start, contention, shard skew) is identified or explicitly ruled out.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-dataset-shadow-validation',
      description:
        'Every substantial dataset version must clear the champion models in shadow before '
        + 'training pipelines pick it up; the planner sequences the shadow traffic so the new '
        + 'cut proves itself on live volumes first.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.dataset.versioned', tenantId: 'tenant-default' } },
      condition: 'event.payload.rows >= 100000',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Dataset {{event.payload.dataset}} version {{event.payload.version}} landed with '
          + '{{event.payload.rows}} rows (schema {{event.payload.schemaHash}}). Plan the shadow '
          + 'validation: which of the {{event.payload.downstreamModels}} downstream models '
          + 're-validate first, the traffic share each shadow run gets, and the gate metrics that '
          + 'must hold before the version becomes the training default.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.dataset' },
        successCriteria: [
          'A shadow-validation sequence for {{event.payload.dataset}} {{event.payload.version}} exists with per-model traffic shares.',
          'Gate metrics and their thresholds are recorded before any shadow run starts.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-poison-dataset-quarantine',
      description:
        'A new version with half or fewer of the previous rows is an upstream amputation — a '
        + 'silent partition drop or a broken extraction; the analyst quarantines the cut before '
        + 'training jobs bake it into model weights.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.dataset.versioned', tenantId: 'tenant-default' } },
      condition: 'event.payload.rows <= event.payload.prevRows * 0.5',
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Dataset {{event.payload.dataset}} version {{event.payload.version}} arrived with '
          + '{{event.payload.rows}} rows against {{event.payload.prevRows}} previously — a '
          + 'probable upstream partition drop. Quarantine now: freeze the version out of training '
          + 'pipelines, identify the missing partitions, and list the '
          + '{{event.payload.downstreamModels}} models that would have trained on the truncated cut.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.dataset' },
        successCriteria: [
          'Version {{event.payload.version}} of {{event.payload.dataset}} is quarantined from training pipelines.',
          'The missing partitions are identified with the upstream job that dropped them.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-model-card-compliance',
      description:
        'A features-dataset version whose schema is not yet reflected in the model card breaks '
        + 'the lineage the card promises; the auditor walks the card against the new version and '
        + 'records exactly what must be amended before the cut ships to training.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.dataset.versioned', tenantId: 'tenant-default' } },
      condition: "event.payload.modelCardCurrent == false and matches(event.payload.dataset, 'features.*')",
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Dataset {{event.payload.dataset}} moved to version {{event.payload.version}} (schema '
          + '{{event.payload.schemaHash}}) but the model card still describes an older cut. Audit '
          + 'the card: lineage entries, feature definitions and schema references that went '
          + 'stale, and the exact amendments needed before {{event.payload.downstreamModels}} '
          + 'downstream models adopt the version.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.version' },
        successCriteria: [
          'Every stale lineage or schema reference in the {{event.payload.dataset}} card is listed.',
          'Card amendments are proposed with owners and a completion deadline.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 3, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-cost-spike-containment',
      description:
        'An hourly inference cost at double its baseline is a budget fire: the auditor '
        + 'reconstructs where the money went — request mix, batch ratio, idle GPU minutes — and '
        + 'names the knob that pulls the spend back before the day\'s budget is gone.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.inference.cost_spike', tenantId: 'tenant-default' } },
      condition: 'event.payload.hourlyCost > event.payload.baselineCost * 2',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Model {{event.payload.model}} in region {{event.payload.region}} is burning '
          + '{{event.payload.hourlyCost}}/hour against a {{event.payload.baselineCost}} baseline '
          + '({{event.payload.gpuHours}} GPU-hours). Audit the spend against '
          + '{{event.payload.costPolicy}}: request-mix shift, batching collapse, idle capacity, '
          + 'and the containment action that restores baseline first.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.costPolicy' },
        successCriteria: [
          'The {{event.payload.model}} spend is decomposed with the dominant driver named.',
          'A containment action restores the hourly cost toward {{event.payload.baselineCost}} with an owner.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-feature-freshness-backfill',
      description:
        'A feature past its SLA silently degrades every model that reads it; the planner sizes '
        + 'the backfill, orders the reading models by lag tolerance, and sequences the recompute '
        + 'so the freshest features land where they matter most.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.feature.freshness', tenantId: 'tenant-default' } },
      condition: 'event.payload.lagMinutes > event.payload.slaMinutes and event.payload.downstreamModels >= 1',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Feature {{event.payload.feature}} is {{event.payload.lagMinutes}} minutes old against '
          + 'a {{event.payload.slaMinutes}}-minute SLA (pipeline {{event.payload.pipeline}}). '
          + 'Plan the recovery: backfill windows from the source of truth, the '
          + '{{event.payload.downstreamModels}} reading models ordered by lag tolerance, and the '
          + 'checkpoint where stale-score alerts stand down.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.pipeline' },
        successCriteria: [
          'A backfill plan for {{event.payload.feature}} exists with replay windows and cost.',
          'Reading models are ordered by lag tolerance with the alert stand-down checkpoint named.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-gpu-saturation-capacity',
      description:
        'GPU saturation holding above 90 percent for ten minutes means the next training job '
        + 'queues behind everyone else\'s; the planner makes the capacity call — rebalance pools, '
        + 'extend reservations, or throttle batch inference — before the queue becomes the '
        + 'incident.',
      enabled: true,
      kind: 'threshold',
      match: {
        kind: 'threshold',
        threshold: { metric: 'mlops_gpu_saturation', comparator: '>', threshold: 90, sustainedMs: 600_000, resetThreshold: 80 },
      },
      condition: 'true',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'GPU saturation has held above 90% (now {{metrics.mlops_gpu_saturation}}%). Make the '
          + 'capacity call: which pools can rebalance, which reservations extend, and which '
          + 'batch-inference workloads throttle first — with the queue-time tradeoff each option '
          + 'buys.',
        contextPaths: { mission: 'rule.description', task_context: 'metrics.mlops_gpu_saturation' },
        successCriteria: [
          'A capacity decision is recorded with its queue-time tradeoff.',
          'The throttled or rebalanced workloads are named with owners.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 2, maxActiveAgents: 2, maxPending: 2 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-inference-error-circuit',
      description:
        'An inference error rate over five percent sustained for five minutes is a '
        + 'circuit-breaker condition: the ops runner trips the breaker per the runbook — drain, '
        + 'fail static, or fail open — and verifies recovery before traffic returns.',
      enabled: true,
      kind: 'threshold',
      match: {
        kind: 'threshold',
        threshold: { metric: 'mlops_inference_error_rate', comparator: '>', threshold: 5, sustainedMs: 300_000, resetThreshold: 2 },
      },
      condition: 'true',
      render: {
        templateSlug: 'ops-runner',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'The inference error rate has held above 5% for five minutes (now '
          + '{{metrics.mlops_inference_error_rate}}%). Execute the circuit runbook: trip the '
          + 'affected endpoints to their fallback mode, confirm the error rate crosses back under '
          + 'the re-arm line, and route traffic back only after two clean minutes.',
        contextPaths: { mission: 'rule.description', runbook: 'rule.name' },
        successCriteria: [
          'The circuit is tripped and endpoints are in their documented fallback mode.',
          'Traffic returns only after the error rate re-arms below the reset threshold.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 900_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-nightly-eval-sweep',
      description:
        'At 03:00 any eval suite whose results are older than policy gets swept into the '
        + 'morning\'s validation plan, so stale "passing" scores never survive to a second day '
        + 'of deploys.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '0 3 * * *', timezone: 'UTC' } },
      condition: 'metrics.mlops_stale_eval_suites > 0',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Nightly eval sweep: {{metrics.mlops_stale_eval_suites}} eval suites have results older '
          + 'than policy. Plan the morning validation: which suites run first, which models they '
          + 'gate, and which deploy windows hold until fresh scores exist.',
        contextPaths: { mission: 'rule.description', task_context: 'metrics.mlops_stale_eval_suites' },
        successCriteria: [
          'Every stale suite is scheduled with its model and gate.',
          'Deploy windows blocked by missing fresh scores are named explicitly.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mlops-weekly-retrain-scan',
      description:
        'Every Monday at 06:00 the scout composes the week\'s retraining shortlist — models '
        + 'whose drift trend, feature churn and eval deltas make them candidates — so the '
        + 'retraining board starts with candidates, not a blank page.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '0 6 * * mon', timezone: 'UTC' } },
      condition: 'metrics.mlops_drift_watch_models > 0',
      render: {
        templateSlug: 'research-scout',
        overrides: [],
        instructionTemplate:
          'Weekly retrain scan: {{metrics.mlops_drift_watch_models}} models sit on the drift '
          + 'watch. Scout the shortlist: for each, the drift trend, recent feature churn and '
          + 'eval deltas, plus the one model that most deserves a retraining slot this week and '
          + 'why.',
        contextPaths: { mission: 'rule.description' },
        successCriteria: [
          'Every drift-watch model appears with its trend and churn evidence.',
          'One model is nominated for this week\'s retraining slot with reasoning.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'canary-drift-critical',
      description: 'A canary promotion model drifting at PSI 0.47 against a fresh baseline.',
      name: 'custom.model.drift',
      priority: 'urgent',
      payload: {
        model: 'risk-rf-v9',
        dataset: 'features.risk.v2',
        driftScore: 0.47,
        baseline: 'baseline-2025-11-14',
        metric: 'psi',
        window: '72h',
        baselineAgeDays: 41,
        modelStage: 'canary',
        ownerTeam: 'credit-ml',
        title: 'Canary risk-rf-v9 drifting at PSI 0.47',
      },
      mustMatch: ['mlops-drift-severity-investigation', 'mlops-canary-drift-hold'],
      mustNotMatch: ['mlops-drift-early-watch', 'mlops-stale-baseline-recut'],
    },
    {
      exampleId: 'production-drift-stale-baseline',
      description: 'A production model drifting moderately against a 132-day-old baseline.',
      name: 'custom.model.drift',
      payload: {
        model: 'fraud-xgb-v7',
        dataset: 'features.payments.v3',
        driftScore: 0.31,
        baseline: 'baseline-2025-08-30',
        metric: 'psi',
        window: '7d',
        baselineAgeDays: 132,
        modelStage: 'production',
        ownerTeam: 'fraud-ml',
        title: 'fraud-xgb-v7 drifting against a stale baseline',
      },
      mustMatch: ['mlops-drift-early-watch', 'mlops-stale-baseline-recut'],
      mustNotMatch: ['mlops-drift-severity-investigation', 'mlops-canary-drift-hold'],
    },
    {
      exampleId: 'regression-multi-case',
      description: 'An eval suite regressed 6.4% across two failing case groups.',
      name: 'custom.model.regression',
      priority: 'urgent',
      payload: {
        model: 'fraud-xgb-v7',
        evalSuite: 'fraud-eval-v12',
        regressionPct: 6.4,
        baseline: 'v7-baseline-metrics',
        cases: ['capture_rate_amex', 'false_positive_rewards'],
        ownerTeam: 'fraud-ml',
        title: 'fraud-eval-v12 regressed 6.4% on two case groups',
      },
      mustMatch: ['mlops-regression-acceptance-audit', 'mlops-regression-rollback-harness'],
      mustNotMatch: [],
    },
    {
      exampleId: 'regression-single-case',
      description: 'A 7.1% regression confined to one case group — audit yes, harness no.',
      name: 'custom.model.regression',
      payload: {
        model: 'rank-dnn-v3',
        evalSuite: 'ranking-eval-v4',
        regressionPct: 7.1,
        baseline: 'v3-baseline-metrics',
        cases: ['ndcg_long_tail'],
        ownerTeam: 'search-ml',
        title: 'ranking-eval-v4 single-case regression at 7.1%',
      },
      mustMatch: ['mlops-regression-acceptance-audit'],
      mustNotMatch: ['mlops-regression-rollback-harness'],
    },
    {
      exampleId: 'latency-budget-breach',
      description: 'A vision endpoint at 4200ms p99 against a 2400ms serving budget.',
      name: 'custom.inference.timeout',
      priority: 'urgent',
      payload: {
        model: 'vision-resnet-v5',
        endpoint: 'inference.vision.eu',
        p99Ms: 4200,
        budgetMs: 2400,
        p50Ms: 380,
        region: 'eu',
        runbook: 'rb-inference-latency',
        ownerTeam: 'ml-platform',
        title: 'vision p99 at 4200ms against a 2400ms budget',
      },
      mustMatch: ['mlops-inference-latency-escalation'],
      mustNotMatch: ['mlops-latency-tail-watch'],
    },
    {
      exampleId: 'latency-tail-straggler',
      description: 'A p99 inside budget but nearly sixteen times the p50 — a straggler shape.',
      name: 'custom.inference.timeout',
      payload: {
        model: 'nlp-embed-v2',
        endpoint: 'inference.nlp.us',
        p99Ms: 1900,
        budgetMs: 2400,
        p50Ms: 120,
        region: 'us',
        runbook: 'rb-inference-latency',
        ownerTeam: 'ml-platform',
        title: 'nlp-embed-v2 p99 fifteen times its p50 while inside budget',
      },
      mustMatch: ['mlops-latency-tail-watch'],
      mustNotMatch: ['mlops-inference-latency-escalation'],
    },
    {
      exampleId: 'poison-dataset-version',
      description: 'A dataset version landing with 80% fewer rows than the previous cut.',
      name: 'custom.dataset.versioned',
      priority: 'urgent',
      payload: {
        dataset: 'features.payments.v3',
        version: 'v3.42.0',
        rows: 8_100_000,
        schemaHash: '9f2c61ab',
        prevRows: 42_000_000,
        modelCardCurrent: false,
        downstreamModels: 6,
        ownerTeam: 'payments-data',
        title: 'payments.v3 row count collapsed 80% at v3.42.0',
      },
      mustMatch: [
        'mlops-dataset-shadow-validation',
        'mlops-poison-dataset-quarantine',
        'mlops-model-card-compliance',
      ],
      mustNotMatch: [],
    },
    {
      exampleId: 'routine-dataset-version',
      description: 'A routine small-slice dataset version with an up-to-date model card.',
      name: 'custom.dataset.versioned',
      payload: {
        dataset: 'features.sessions.v8',
        version: 'v8.3.1',
        rows: 42_000,
        schemaHash: 'c41d77e0',
        prevRows: 41_800,
        modelCardCurrent: true,
        downstreamModels: 2,
        ownerTeam: 'identity-data',
        title: 'sessions.v8 routine slice at v8.3.1',
      },
      mustMatch: [],
      mustNotMatch: [
        'mlops-dataset-shadow-validation',
        'mlops-poison-dataset-quarantine',
        'mlops-model-card-compliance',
      ],
    },
    {
      exampleId: 'cost-spike-eu',
      description: 'An LLM router burning 840/hour in EU against a 310/hour baseline.',
      name: 'custom.inference.cost_spike',
      priority: 'urgent',
      payload: {
        model: 'llm-router-v4',
        hourlyCost: 840,
        baselineCost: 310,
        region: 'eu',
        gpuHours: 112,
        costPolicy: 'policy.inference-cost-v3',
        ownerTeam: 'ml-platform',
        title: 'llm-router-v4 burning 2.7x its hourly baseline',
      },
      mustMatch: ['mlops-cost-spike-containment'],
      mustNotMatch: [],
    },
    {
      exampleId: 'feature-lag-breach',
      description: 'A fraud feature 214 minutes stale against a 60-minute SLA.',
      name: 'custom.feature.freshness',
      priority: 'urgent',
      payload: {
        feature: 'merchant_risk_score',
        lagMinutes: 214,
        slaMinutes: 60,
        pipeline: 'plg-features-risk',
        downstreamModels: 3,
        ownerTeam: 'fraud-ml',
        title: 'merchant_risk_score 214 minutes stale against a 60-minute SLA',
      },
      mustMatch: ['mlops-feature-freshness-backfill'],
      mustNotMatch: [],
    },
  ],
};
