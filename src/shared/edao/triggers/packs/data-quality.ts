/**
 * triggers/packs/data-quality.ts — The Data Quality pack.
 *
 * Data-platform automation: schema drift on pipelines, freshness SLA
 * breaches, null-rate spikes and reconciliation mismatches between
 * systems of record. The pack treats data defects exactly like
 * production incidents — quarantine the damage, plan the backfill,
 * review the code that let it happen, and notify the owners who depend
 * on the dataset.
 *
 * Event family payload contracts (full schema on every record):
 *
 *   custom.pipeline.schema_drift ::
 *     { pipelineId, dataset, changeType ('new_column'|'dropped_column'|
 *       'type_change'|'rename'|'format_change'), breakingEvaluation
 *       ('breaking'|'maybe_breaking'|'non_breaking'), downstreamConsumers,
 *       ownerTeam, sourceSystem, title }
 *   custom.freshness.late ::
 *     { dataset, pipelineId, expectedMinutes, actualMinutes, slaTier
 *       ('platinum'|'gold'|'silver'|'bronze'), downstreamDashboards,
 *       ownerTeam, title }
 *   custom.null_rate.spike ::
 *     { dataset, column, baselineNullRate, currentNullRate, rowsScanned,
 *       distinctValuesDrop: boolean, pipelineId, title }
 *   custom.reconciliation.mismatch ::
 *     { reconciliationId, leftSystem, rightSystem, mismatchedRows,
 *       totalRows, toleranceRows, moneyInvolved: boolean, categories:
 *       string[], ownerTeam, title }
 *
 * Stance: breaking drift and platinum freshness breaches quarantine at
 * P0; blast radius gets planned; type changes get consumer code
 * reviews; null patterns get producer reviews; money mismatches get
 * analysts before they get accountants. A 02:00 pipeline health sweep
 * and a sustained SLA-breach threshold watch the aggregate health.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the data-quality domain. */
export const dataQualityPack: TriggerPack = {
  packId: 'data-quality',
  name: 'Data Quality Pack',
  description:
    'Data-platform incident automation over schema drift, freshness, null rates and '
    + 'reconciliation: breaking changes quarantine impacted datasets, backfill plans size the '
    + 'recovery, consumer and producer code reviews catch the code that caused the defect, and '
    + 'reconciliation mismatches get analysts before finance asks. Slow-burn aggregate health is '
    + 'covered by a nightly sweep and a sustained SLA-breach threshold.',
  domain: 'data-platform',
  tags: ['data-quality', 'schema-drift', 'freshness', 'nulls', 'reconciliation', 'backfill'],
  rules: [
    {
      name: 'dq-breaking-drift-quarantine',
      description:
        'A breaking schema change upstream breaks every consumer at once; the analyst quarantines '
        + 'the impacted dataset partitions before downstream jobs poison their own outputs.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.pipeline.schema_drift', tenantId: 'tenant-default' } },
      condition: "event.payload.breakingEvaluation == 'breaking'",
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Breaking schema drift on {{event.payload.dataset}} (pipeline {{event.payload.pipelineId}}, '
          + '{{event.payload.changeType}} from {{event.payload.sourceSystem}}). Quarantine analysis: '
          + 'which partitions are tainted, which downstream jobs must be paused, and the blast '
          + 'radius across {{event.payload.downstreamConsumers}} consumers.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.dataset' },
        successCriteria: [
          'Tainted partitions of {{event.payload.dataset}} are identified and quarantined.',
          'Every downstream job that must pause is named with its owner.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-drift-blast-radius-planner',
      description:
        'Twelve-plus downstream consumers means the drift is a migration project, not a fix; '
        + 'the planner sequences the consumer-by-consumer rollout.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.pipeline.schema_drift', tenantId: 'tenant-default' } },
      condition: 'event.payload.downstreamConsumers >= 12',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Schema drift on {{event.payload.dataset}} hits {{event.payload.downstreamConsumers}} '
          + 'downstream consumers (owner: {{event.payload.ownerTeam}}). Plan the consumer migration: '
          + 'dependency order, dual-read windows, and the cutoff date after which the old schema '
          + 'disappears.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.ownerTeam' },
        successCriteria: [
          'A consumer-by-consumer migration plan exists in dependency order.',
          'Each consumer has a dual-read window and a cutoff date.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-type-change-consumer-review',
      description:
        'Type changes survive quiet hours and detonate at the first aggregation; the reviewer '
        + 'walks every consumer query path before the weekend does it for them.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.pipeline.schema_drift', tenantId: 'tenant-default' } },
      condition: "event.payload.changeType == 'type_change' and event.payload.breakingEvaluation != 'non_breaking'",
      render: {
        templateSlug: 'code-reviewer',
        overrides: [],
        instructionTemplate:
          'Type change detected on {{event.payload.dataset}} ({{event.payload.changeType}} from '
          + '{{event.payload.sourceSystem}}, evaluated {{event.payload.breakingEvaluation}}). Review '
          + 'the consumer code paths against the new type: implicit casts, sort orders, and '
          + 'aggregations that silently change meaning.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.sourceSystem' },
        successCriteria: [
          'Every consumer query path on {{event.payload.dataset}} is reviewed for the new type.',
          'Each silently-changing aggregation or cast is flagged with a fix.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-nonbreaking-catalog-sync',
      description:
        'Non-breaking changes still rot the catalog if nobody syncs it; the low-urgency planner '
        + 'keeps the metadata true so discovery keeps working.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.pipeline.schema_drift', tenantId: 'tenant-default' } },
      condition: "event.payload.breakingEvaluation == 'non_breaking' and event.payload.downstreamConsumers >= 3",
      render: {
        templateSlug: 'planner',
        overrides: [{ path: 'model.temperature', value: 0.3 }],
        instructionTemplate:
          'Non-breaking change on {{event.payload.dataset}} ({{event.payload.changeType}}) still '
          + 'needs a catalog sync for {{event.payload.downstreamConsumers}} consumers. Plan the '
          + 'metadata update: column docs, lineage entries, and the owner sign-offs needed.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.ownerTeam' },
        successCriteria: [
          'A catalog-sync task list for {{event.payload.dataset}} exists with column docs.',
          'Owner sign-offs are requested with a deadline.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 3, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-dropped-column-hot',
      description:
        'A dropped column with five-plus live consumers is a staged outage; the analyst finds '
        + 'which consumers still reference it before their next run fails.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.pipeline.schema_drift', tenantId: 'tenant-default' } },
      condition: "event.payload.changeType == 'dropped_column' and event.payload.downstreamConsumers >= 5",
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Column dropped from {{event.payload.dataset}} while {{event.payload.downstreamConsumers}} '
          + 'consumers remain live. Find the hot references: which jobs and dashboards still read the '
          + 'dropped column, which fail next, and the temporary backfill that buys them time.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.dataset' },
        successCriteria: [
          'Every live reference to the dropped column in {{event.payload.dataset}} is listed.',
          'A backfill or shim plan exists for the failing consumers.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-freshness-platinum-breach',
      description:
        'Platinum-tier datasets feed exec dashboards and money decisions; a breach is a P0 '
        + 'with a named analyst attached, not a ticket.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.freshness.late', tenantId: 'tenant-default' } },
      condition: "event.payload.slaTier == 'platinum' and event.payload.actualMinutes > event.payload.expectedMinutes",
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Platinum freshness breach on {{event.payload.dataset}}: {{event.payload.actualMinutes}} '
          + 'minutes late against {{event.payload.expectedMinutes}} expected (pipeline '
          + '{{event.payload.pipelineId}}). Diagnose now: upstream lag, stuck partition, or dropped '
          + 'run — and post the recovery ETA to the {{event.payload.ownerTeam}} dashboards.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.dataset' },
        successCriteria: [
          'The root cause of the {{event.payload.dataset}} lateness is identified with evidence.',
          'A recovery ETA is posted where dashboard consumers will see it.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 120_000, dedupWindowMs: 480_000, maxFiresPerMinute: 15, maxActiveAgents: 6, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-freshness-backfill-planner',
      description:
        'Three-times-over freshness is a lost window that needs a backfill plan, not a resume '
        + 'button; the planner sizes the backfill against downstream cost.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.freshness.late', tenantId: 'tenant-default' } },
      condition: 'event.payload.actualMinutes >= event.payload.expectedMinutes * 3',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Dataset {{event.payload.dataset}} is {{event.payload.actualMinutes}} minutes late — '
          + 'three times its {{event.payload.expectedMinutes}}-minute freshness. Plan the backfill: '
          + 'replay windows, compute cost, priority order for downstream rebuilds, and whether '
          + 'incremental catch-up is even safe.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.ownerTeam' },
        successCriteria: [
          'A backfill plan for {{event.payload.dataset}} exists with replay windows and cost.',
          'Downstream rebuild priority order is recorded.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-freshness-dashboard-blast',
      description:
        'Ten-plus dashboards showing stale data is a trust event — people quietly stop '
        + 'believing the numbers; the planner coordinates the owner notification wave.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.freshness.late', tenantId: 'tenant-default' } },
      condition: 'event.payload.downstreamDashboards >= 10 and event.payload.actualMinutes > event.payload.expectedMinutes',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Freshness breach on {{event.payload.dataset}} touches '
          + '{{event.payload.downstreamDashboards}} dashboards. Plan the notification wave: which '
          + 'dashboard owners must hear, what the stale-data banner should say, and the recovery '
          + 'checkpoint when banners come down.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.ownerTeam' },
        successCriteria: [
          'Every affected dashboard has an owner notified with banner text.',
          'A banner-removal checkpoint is defined with a verification step.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-null-critical-column',
      description:
        'A column that was 2% null going 50%+ null broke something upstream in a way that '
        + 'silently wipes keys; the analyst finds the rupture point before joins multiply it.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.null_rate.spike', tenantId: 'tenant-default' } },
      condition: 'event.payload.currentNullRate >= 0.5 and event.payload.baselineNullRate <= 0.02',
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Null-rate rupture: {{event.payload.column}} on {{event.payload.dataset}} jumped from a '
          + '{{event.payload.baselineNullRate}} baseline to {{event.payload.currentNullRate}} across '
          + '{{event.payload.rowsScanned}} rows. Find the rupture: which upstream change stopped '
          + 'populating the field, and which downstream joins are now silently dropping rows.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.dataset' },
        successCriteria: [
          'The upstream change behind the null rupture on {{event.payload.column}} is identified.',
          'Downstream joins silently dropping rows are listed with row-count evidence.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-null-distinct-collapse',
      description:
        'Nulls flooding in while distinct values collapse is a lookup-table failure signature; '
        + 'the analyst verifies which dimension stopped matching.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.null_rate.spike', tenantId: 'tenant-default' } },
      condition: 'event.payload.distinctValuesDrop == true and event.payload.currentNullRate >= 0.3',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Dimension-collapse signature: {{event.payload.column}} on {{event.payload.dataset}} shows '
          + 'both rising nulls ({{event.payload.currentNullRate}}) and a distinct-value drop. Verify '
          + 'which lookup or dimension table stopped matching, when it diverged, and the missing-key '
          + 'list that needs backfilling.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.dataset' },
        successCriteria: [
          'The diverged dimension behind {{event.payload.column}} is named with the divergence time.',
          'A missing-key backfill list is produced.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-null-gradual-producer-review',
      description:
        'Nulls creeping to 5x baseline without a spike usually trace to producer logic — an '
        + 'optional field quietly going extinct; the reviewer finds the code path.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.null_rate.spike', tenantId: 'tenant-default' } },
      condition: 'event.payload.currentNullRate >= event.payload.baselineNullRate * 5 and event.payload.currentNullRate < 0.3',
      render: {
        templateSlug: 'code-reviewer',
        overrides: [],
        instructionTemplate:
          'Gradual null growth on {{event.payload.column}} ({{event.payload.dataset}}): '
          + '{{event.payload.currentNullRate}} against a {{event.payload.baselineNullRate}} baseline, '
          + 'below rupture thresholds. Review the producer path in pipeline '
          + '{{event.payload.pipelineId}}: which write branch stopped populating the field and when '
          + 'it shipped.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.pipelineId' },
        successCriteria: [
          'The producer code path behind the null growth is identified with its ship date.',
          'A fix or explicit deprecation decision is recommended.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-recon-money-mismatch',
      description:
        'A financial reconciliation above tolerance is an accounting problem in minutes, not '
        + 'hours; the analyst produces the mismatch ledger finance will ask for.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.reconciliation.mismatch', tenantId: 'tenant-default' } },
      condition: 'event.payload.moneyInvolved == true and event.payload.mismatchedRows > event.payload.toleranceRows',
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Financial reconciliation {{event.payload.reconciliationId}} between '
          + '{{event.payload.leftSystem}} and {{event.payload.rightSystem}} shows '
          + '{{event.payload.mismatchedRows}} rows over a {{event.payload.toleranceRows}} tolerance. '
          + 'Produce the mismatch ledger now: per-row deltas, categories '
          + '({{event.payload.categories}}), and whether exposure is overstatement or understatement.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.leftSystem' },
        successCriteria: [
          'A per-row mismatch ledger for {{event.payload.reconciliationId}} exists.',
          'The exposure direction (over/under) is stated with totals.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-recon-ratio-analyst',
      description:
        'Mismatch ratios past 1% with absolute counts over 100 are systemic join or timing '
        + 'defects; the analyst separates structural mismatch from noise.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.reconciliation.mismatch', tenantId: 'tenant-default' } },
      condition: 'event.payload.mismatchedRows >= event.payload.totalRows * 0.01 and event.payload.mismatchedRows > 100',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Reconciliation {{event.payload.reconciliationId}} is systemically off: '
          + '{{event.payload.mismatchedRows}} of {{event.payload.totalRows}} rows mismatch. Separate '
          + 'structure from noise: which categories ({{event.payload.categories}}) carry the '
          + 'mismatch, and is the shape a join defect, a timing skew, or a real data divergence.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.leftSystem' },
        successCriteria: [
          'The category breakdown of {{event.payload.reconciliationId}} is quantified.',
          'A structure-versus-noise verdict is recorded with the deciding evidence.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-recon-join-review',
      description:
        'Three or more mismatch categories at once usually trace to one join predicate '
        + 'change; the reviewer audits the join logic before anyone hand-patches categories.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.reconciliation.mismatch', tenantId: 'tenant-default' } },
      condition: 'len(event.payload.categories) >= 3',
      render: {
        templateSlug: 'code-reviewer',
        overrides: [],
        instructionTemplate:
          'Reconciliation {{event.payload.reconciliationId}} shows '
          + '{{event.payload.categories}} mismatch categories simultaneously — a single-cause '
          + 'signature. Review the join logic between {{event.payload.leftSystem}} and '
          + '{{event.payload.rightSystem}}: recent predicate changes, key assumptions, and timezone '
          + 'handling that could produce all three at once.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.leftSystem' },
        successCriteria: [
          'The join predicate history between the systems is reviewed with the change named.',
          'A single-cause explanation (or its absence) is documented.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-pipeline-health-sweep',
      description:
        'At 02:00 any pipeline in a failing state gets swept into a morning plan before '
        + 'analysts land on broken dashboards with their coffee.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '0 2 * * *', timezone: 'UTC' } },
      condition: 'metrics.dq_failing_pipelines > 0',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Nightly pipeline health sweep: {{metrics.dq_failing_pipelines}} pipelines are failing. '
          + 'Plan the morning: which failures resolve themselves, which need an owner page, and '
          + 'which datasets will be stale when analysts arrive.',
        contextPaths: { mission: 'rule.description', task_context: 'metrics.dq_failing_pipelines' },
        successCriteria: [
          'Every failing pipeline is triaged as self-resolving, needs-owner, or stale-risk.',
          'The morning plan is posted to the data-platform channel.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
    {
      name: 'dq-sla-breach-threshold',
      description:
        'More than five SLA breaches sustained for five minutes means the platform itself is '
        + 'degrading, not one unlucky dataset; the threshold rule watches the count directly.',
      enabled: true,
      kind: 'threshold',
      match: {
        kind: 'threshold',
        threshold: { metric: 'dq.sla_breach_count', comparator: '>', threshold: 5, sustainedMs: 300_000, resetThreshold: 2 },
      },
      condition: 'true',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'SLA breaches hold at {{metrics.dq_sla_breach_count}} — platform-wide degradation, not a '
          + 'single dataset. Analyze the pattern: shared upstream dependency, scheduler saturation, '
          + 'or infrastructure, and declare the data-platform incident if warranted.',
        contextPaths: { mission: 'rule.description', dataset: 'metrics.dq_sla_breach_count' },
        successCriteria: [
          'A shared-cause analysis across the breaching datasets is produced.',
          'An incident decision (open/decline) is recorded with reasoning.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 3 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'breaking-type-change',
      description: 'A breaking type change on the gold orders dataset with 18 downstream consumers.',
      name: 'custom.pipeline.schema_drift',
      priority: 'urgent',
      payload: {
        pipelineId: 'plg-orders-cdc',
        dataset: 'orders.gold',
        changeType: 'type_change',
        breakingEvaluation: 'breaking',
        downstreamConsumers: 18,
        ownerTeam: 'payments-data',
        sourceSystem: 'mysql-orders',
        title: 'Breaking type change on orders.gold',
      },
      mustMatch: [
        'dq-breaking-drift-quarantine',
        'dq-drift-blast-radius-planner',
        'dq-type-change-consumer-review',
      ],
      mustNotMatch: ['dq-dropped-column-hot', 'dq-nonbreaking-catalog-sync'],
    },
    {
      exampleId: 'nonbreaking-rename',
      description: 'A non-breaking column rename on the events dataset with eight consumers.',
      name: 'custom.pipeline.schema_drift',
      payload: {
        pipelineId: 'plg-events-stream',
        dataset: 'events.silver',
        changeType: 'rename',
        breakingEvaluation: 'non_breaking',
        downstreamConsumers: 8,
        ownerTeam: 'growth-data',
        sourceSystem: 'kafka-events',
        title: 'Non-breaking rename on events.silver',
      },
      mustMatch: ['dq-nonbreaking-catalog-sync'],
      mustNotMatch: [
        'dq-breaking-drift-quarantine',
        'dq-drift-blast-radius-planner',
        'dq-type-change-consumer-review',
        'dq-dropped-column-hot',
      ],
    },
    {
      exampleId: 'dropped-column-consumers',
      description: 'A column dropped from users.silver while seven consumers still read it.',
      name: 'custom.pipeline.schema_drift',
      priority: 'urgent',
      payload: {
        pipelineId: 'plg-users-sync',
        dataset: 'users.silver',
        changeType: 'dropped_column',
        breakingEvaluation: 'breaking',
        downstreamConsumers: 7,
        ownerTeam: 'identity-data',
        sourceSystem: 'pg-users',
        title: 'Column dropped with consumers live',
      },
      mustMatch: ['dq-breaking-drift-quarantine', 'dq-dropped-column-hot'],
      mustNotMatch: [
        'dq-drift-blast-radius-planner',
        'dq-type-change-consumer-review',
        'dq-nonbreaking-catalog-sync',
      ],
    },
    {
      exampleId: 'platinum-freshness-breach',
      description: 'The platinum orders dataset 62 minutes late against a 15-minute SLA.',
      name: 'custom.freshness.late',
      priority: 'urgent',
      payload: {
        dataset: 'orders.gold',
        pipelineId: 'plg-orders-cdc',
        expectedMinutes: 15,
        actualMinutes: 62,
        slaTier: 'platinum',
        downstreamDashboards: 14,
        ownerTeam: 'payments-data',
        title: 'orders.gold 62 minutes stale',
      },
      mustMatch: [
        'dq-freshness-platinum-breach',
        'dq-freshness-backfill-planner',
        'dq-freshness-dashboard-blast',
      ],
      mustNotMatch: [],
    },
    {
      exampleId: 'silver-mild-slip',
      description: 'A mild silver-tier freshness slip that stays under every action threshold.',
      name: 'custom.freshness.late',
      payload: {
        dataset: 'events.silver',
        pipelineId: 'plg-events-stream',
        expectedMinutes: 60,
        actualMinutes: 95,
        slaTier: 'silver',
        downstreamDashboards: 3,
        ownerTeam: 'growth-data',
        title: 'events.silver mildly late',
      },
      mustMatch: [],
      mustNotMatch: [
        'dq-freshness-platinum-breach',
        'dq-freshness-backfill-planner',
        'dq-freshness-dashboard-blast',
      ],
    },
    {
      exampleId: 'null-rupture-merchant-id',
      description: 'merchant_id nulls jumping from half a percent to 62% on payments.gold.',
      name: 'custom.null_rate.spike',
      priority: 'urgent',
      payload: {
        dataset: 'payments.gold',
        column: 'merchant_id',
        baselineNullRate: 0.005,
        currentNullRate: 0.62,
        rowsScanned: 8400000,
        distinctValuesDrop: true,
        pipelineId: 'plg-payments-enrich',
        title: 'merchant_id nulls rupturing',
      },
      mustMatch: ['dq-null-critical-column', 'dq-null-distinct-collapse'],
      mustNotMatch: ['dq-null-gradual-producer-review'],
    },
    {
      exampleId: 'gradual-null-creep',
      description: 'A gradual twelve-percent null level on an opt-in column — producer territory.',
      name: 'custom.null_rate.spike',
      payload: {
        dataset: 'users.silver',
        column: 'email_opt_in',
        baselineNullRate: 0.01,
        currentNullRate: 0.12,
        rowsScanned: 2100000,
        distinctValuesDrop: false,
        pipelineId: 'plg-users-sync',
        title: 'Opt-in column going quietly null',
      },
      mustMatch: ['dq-null-gradual-producer-review'],
      mustNotMatch: ['dq-null-critical-column', 'dq-null-distinct-collapse'],
    },
    {
      exampleId: 'money-recon-mismatch',
      description: 'Ledger-versus-payments reconciliation with 240 rows over a 25-row tolerance.',
      name: 'custom.reconciliation.mismatch',
      priority: 'urgent',
      payload: {
        reconciliationId: 'RC-771',
        leftSystem: 'ledger',
        rightSystem: 'payments',
        mismatchedRows: 240,
        totalRows: 1900000,
        toleranceRows: 25,
        moneyInvolved: true,
        categories: ['double_charge', 'missing_refund'],
        ownerTeam: 'payments-data',
        title: 'Ledger reconciliation over tolerance',
      },
      mustMatch: ['dq-recon-money-mismatch'],
      mustNotMatch: ['dq-recon-ratio-analyst', 'dq-recon-join-review'],
    },
    {
      exampleId: 'recon-category-cluster',
      description: 'An events reconciliation with 4200 mismatched rows across four categories.',
      name: 'custom.reconciliation.mismatch',
      payload: {
        reconciliationId: 'RC-772',
        leftSystem: 'events',
        rightSystem: 'analytics',
        mismatchedRows: 4200,
        totalRows: 180000,
        toleranceRows: 100,
        moneyInvolved: false,
        categories: ['late_arrival', 'dedup_gap', 'schema_alias', 'timezone_skew'],
        ownerTeam: 'growth-data',
        title: 'Analytics reconciliation cluster',
      },
      mustMatch: ['dq-recon-ratio-analyst', 'dq-recon-join-review'],
      mustNotMatch: ['dq-recon-money-mismatch'],
    },
  ],
};
