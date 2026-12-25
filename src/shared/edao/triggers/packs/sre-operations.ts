/**
 * triggers/packs/sre-operations.ts — The SRE Operations pack.
 *
 * Reliability engineering automation: latency and saturation breaches,
 * error-budget burn, deploy lifecycle failures, queue backlogs and the
 * alert channel. The pack listens to the SRE domain events
 * (`custom.metric.threshold_breached`, `custom.deploy.started`,
 * `custom.deploy.failed`, `custom.queue.depth`) plus the first-class
 * `alert.raised` vocabulary event.
 *
 * Event family payload contracts (full schema on every record):
 *
 *   custom.metric.threshold_breached ::
 *     { alertId, metric ('latency.p95'|'error.rate'|'cpu.utilization'|
 *       'memory.pressure'), currentValue, thresholdValue, window, service,
 *       slo ('availability'|'latency'), errorBudgetBurn, region, runbook,
 *       title }
 *   custom.deploy.started ::
 *     { deployId, service, environment ('prod'|'staging'|'canary'),
 *       commit, actor, canaryPercent, runbook, title }
 *   custom.deploy.failed ::
 *     { deployId, service, environment, stage, failureReason,
 *       rollbackAuto: boolean, customerImpact: boolean, durationSeconds,
 *       runbook, title }
 *   custom.queue.depth ::
 *     { queueName, depth, oldestItemSeconds, consumerLag, region, runbook,
 *       title }
 *   alert.raised ::
 *     { alertId, alertName, severity ('critical'|'warning'|'info'),
 *       source, service, dedupKey, runbook: string | null, pagesOnCall,
 *       title }
 *
 * Stance: breaches with customer-visible consequence get responders,
 * everything else gets runners, analysts or watchers sized to the
 * blast radius; a sustained queue-depth threshold and a weekday
 * error-budget review sweep close the loop on the slow failures.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the SRE operations domain. */
export const sreOperationsPack: TriggerPack = {
  packId: 'sre-operations',
  name: 'SRE Operations Pack',
  description:
    'Reliability automation over metrics, deploys, queues and alerts: p95 breaches dispatch '
    + 'runners, error-budget burn dispatches analysts, failed deploys without auto-rollback get '
    + 'a rollback runner, and queue backlogs get drained. A sustained queue-depth threshold rule '
    + 'and a weekday error-budget review sweep watch the slow-burn failures event rules miss.',
  domain: 'observability',
  tags: ['sre', 'latency', 'error-budget', 'deploy', 'queue', 'alert', 'saturation'],
  rules: [
    {
      name: 'sre-latency-p95-runner',
      description:
        'A p95 above two seconds is felt by every user, not just tracked; the runner executes '
        + 'the latency runbook before the error budget is gone.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.metric.threshold_breached', tenantId: 'tenant-default' } },
      condition: "event.payload.metric == 'latency.p95' and event.payload.currentValue > 2000",
      render: {
        templateSlug: 'ops-runner',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'p95 latency for {{event.payload.service}} is {{event.payload.currentValue}}ms against a '
          + '{{event.payload.thresholdValue}}ms threshold ({{event.payload.title}}). Execute '
          + '{{event.payload.runbook}}: shed load, roll back recent changes, and restore the SLO.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'p95 for {{event.payload.service}} is back under {{event.payload.thresholdValue}}ms or a rollback is in flight.',
          'The mitigation step taken is posted with its measured effect.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-error-budget-burn-analyst',
      description:
        'Burning the error budget at twice the planned rate ends the month with no budget left; '
        + 'the analyst sizes the burn and names the dominant failure mode.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.metric.threshold_breached', tenantId: 'tenant-default' } },
      condition: 'event.payload.errorBudgetBurn >= 2',
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.15 }],
        instructionTemplate:
          'Error budget for {{event.payload.slo}} is burning at {{event.payload.errorBudgetBurn}}x '
          + '(alert {{event.payload.alertId}} on {{event.payload.service}}). Quantify remaining '
          + 'budget, project exhaustion, and rank the failure modes eating it.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.metric' },
        successCriteria: [
          'A burn report for {{event.payload.alertId}} projects budget exhaustion to a date.',
          'The top failure mode is named with its share of the burn.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-saturation-capacity-runner',
      description:
        'CPU or memory above 85% is the last warning before latency collapse; the runner checks '
        + 'headroom and executes the saturation runbook before users notice.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.metric.threshold_breached', tenantId: 'tenant-default' } },
      condition: "event.payload.metric in ['cpu.utilization', 'memory.pressure'] and event.payload.currentValue >= 85",
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Saturation alert {{event.payload.alertId}}: {{event.payload.metric}} on '
          + '{{event.payload.service}} ({{event.payload.region}}) is {{event.payload.currentValue}} '
          + 'against an 85 floor. Run {{event.payload.runbook}}: check headroom, shed or scale, and '
          + 'report the margin restored.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'Headroom on {{event.payload.service}} is reported before and after the action.',
          'The saturation value is back below 85 or a capacity ticket exists.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-error-rate-slo-responder',
      description:
        'An error rate over 5% on an availability SLO is a customer-facing incident in everything '
        + 'but name; treat it as one.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.metric.threshold_breached', tenantId: 'tenant-default' } },
      condition: "event.payload.metric == 'error.rate' and event.payload.currentValue >= 5 and event.payload.slo == 'availability'",
      render: {
        templateSlug: 'incident-responder',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Treat error-rate breach {{event.payload.alertId}} as an incident: {{event.payload.service}} '
          + 'in {{event.payload.region}} is failing {{event.payload.currentValue}}% of requests against '
          + 'the availability SLO. Triage, mitigate, and start a timeline.',
        contextPaths: { mission: 'event.payload.title', incident_context: 'event.payload.alertId' },
        successCriteria: [
          'The error rate on {{event.payload.service}} is dropping with a named mitigation.',
          'An incident timeline exists for alert {{event.payload.alertId}}.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 120_000, dedupWindowMs: 480_000, maxFiresPerMinute: 15, maxActiveAgents: 6, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-borderline-breach-analyst',
      description:
        'Breaches within 5% of the threshold are usually noise, but somebody has to look before '
        + 'the SRE team tunes the alert away; the analyst confirms signal versus flutter.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.metric.threshold_breached', tenantId: 'tenant-default' } },
      condition: 'event.payload.currentValue <= event.payload.thresholdValue * 1.05',
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.3 }],
        instructionTemplate:
          'Breach {{event.payload.alertId}} on {{event.payload.metric}} is borderline '
          + '({{event.payload.currentValue}} vs {{event.payload.thresholdValue}} over '
          + '{{event.payload.window}}). Decide: real degradation or threshold flutter, and recommend '
          + 'whether the alert needs a wider margin.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.metric' },
        successCriteria: [
          'A signal-or-flutter verdict for {{event.payload.alertId}} cites the surrounding window.',
          'A concrete alert-tuning recommendation is produced.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-prod-deploy-watchdog',
      description:
        'Every production rollout gets a watchdog for the observation window: deploys are the '
        + 'single largest cause of sev1s, and the watch has to start when the deploy does.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.deploy.started', tenantId: 'tenant-default' } },
      condition: "event.payload.environment == 'prod'",
      render: {
        templateSlug: 'watcher',
        overrides: [{ path: 'quotas.maxLifetimeMs', value: 7_200_000 }],
        instructionTemplate:
          'Production deploy {{event.payload.deployId}} ({{event.payload.title}}, commit '
          + '{{event.payload.commit}} by {{event.payload.actor}}) is rolling out. Watch error rate, '
          + 'latency and saturation on {{event.payload.service}} and abort per '
          + '{{event.payload.runbook}} on regression.',
        contextPaths: { mission: 'event.payload.title', watch_scope: 'event.payload.service' },
        successCriteria: [
          'A regression/no-regression verdict is posted for deploy {{event.payload.deployId}}.',
          'Any abort recommendation names the breaching metric.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-canary-shift-gate',
      description:
        'Shifting canary traffic past a quarter means the gate checks must be green; the runner '
        + 'verifies the gates before the shift lands on everyone.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.deploy.started', tenantId: 'tenant-default' } },
      condition: "event.payload.environment == 'canary' and event.payload.canaryPercent >= 25",
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Canary deploy {{event.payload.deployId}} is shifting to {{event.payload.canaryPercent}}% of '
          + 'traffic on {{event.payload.service}}. Verify the canary gates from '
          + '{{event.payload.runbook}} (error rate, latency, saturation) and hold or proceed.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'Every canary gate for {{event.payload.deployId}} is explicitly pass or fail.',
          'A hold decision is escalated with the failing gate.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-deploy-rollback-runner',
      description:
        'A failed deploy that did not auto-rollback is still serving bad code; the rollback '
        + 'runner acts in seconds instead of waiting for a human to accept the obvious.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.deploy.failed', tenantId: 'tenant-default' } },
      condition: 'event.payload.rollbackAuto == false',
      render: {
        templateSlug: 'ops-runner',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Deploy {{event.payload.deployId}} of {{event.payload.service}} failed at stage '
          + '{{event.payload.stage}} ("{{event.payload.failureReason}}") with NO auto-rollback. '
          + 'Execute the rollback in {{event.payload.runbook}} and confirm the previous version serves.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'The previous version of {{event.payload.service}} is confirmed serving.',
          'The rollback trail for {{event.payload.deployId}} is logged.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 30, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-deploy-impact-responder',
      description:
        'A failed deploy that hurt customers is an incident with a known cause; the responder '
        + 'opens the timeline and drives mitigation in parallel with the rollback.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.deploy.failed', tenantId: 'tenant-default' } },
      condition: 'event.payload.customerImpact == true',
      render: {
        templateSlug: 'incident-responder',
        overrides: [],
        instructionTemplate:
          'Deploy {{event.payload.deployId}} of {{event.payload.service}} failed with customer impact '
          + '({{event.payload.title}}). Drive this as an incident: timeline, comms, and verification '
          + 'that the rollback in {{event.payload.runbook}} actually stopped the impact.',
        contextPaths: { mission: 'event.payload.title', incident_context: 'event.payload.deployId' },
        successCriteria: [
          'An incident timeline for {{event.payload.deployId}} exists with mitigation steps.',
          'Customer impact is verified ended, not assumed.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-deploy-long-failure-digest',
      description:
        'Deploys that churn for five-plus minutes before dying burned CI capacity and on-call '
        + 'attention; the digest writer captures what the time was spent on.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.deploy.failed', tenantId: 'tenant-default' } },
      condition: 'event.payload.durationSeconds > 300',
      render: {
        templateSlug: 'summarizer',
        overrides: [{ path: 'model.temperature', value: 0.2 }],
        instructionTemplate:
          'Deploy {{event.payload.deployId}} ran {{event.payload.durationSeconds}} seconds before '
          + 'failing at {{event.payload.stage}}. Digest "{{event.payload.failureReason}}" into a '
          + 'one-screen postmortem-lite: what stage ate the time and what to fail fast on next time.',
        contextPaths: { mission: 'event.payload.title', source_material: 'event.payload.failureReason' },
        successCriteria: [
          'A one-screen digest of {{event.payload.deployId}} exists.',
          'The slowest stage is named with a fail-fast recommendation.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 3, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-deploy-flaky-cause-auditor',
      description:
        'Failure reasons blaming timeouts or flakiness are the CI system crying wolf; the auditor '
        + 'quantifies how much of the red is infrastructure noise.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.deploy.failed', tenantId: 'tenant-default' } },
      condition: "matches(event.payload.failureReason, '*timeout*') or matches(event.payload.failureReason, '*flake*')",
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Deploy {{event.payload.deployId}} failed with "{{event.payload.failureReason}}" — a '
          + 'flakiness signature at stage {{event.payload.stage}}. Audit the failure: infrastructure '
          + 'noise or real defect, with the retry history as evidence.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.stage' },
        successCriteria: [
          'A noise-or-defect verdict for {{event.payload.deployId}} cites the retry history.',
          'Flaky steps are named for quarantine.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-queue-backlog-runner',
      description:
        'Ten thousand queued items or one item older than ten minutes means consumers cannot '
        + 'catch up on their own; the runner intervenes before the lag compounds.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.queue.depth', tenantId: 'tenant-default' } },
      condition: 'event.payload.depth >= 10000 or event.payload.oldestItemSeconds >= 600',
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Queue {{event.payload.queueName}} in {{event.payload.region}} is at depth '
          + '{{event.payload.depth}} with the oldest item {{event.payload.oldestItemSeconds}}s old '
          + '({{event.payload.title}}). Drain it per {{event.payload.runbook}}: scale consumers, '
          + 'replay or shed, and restore freshness.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'Queue {{event.payload.queueName}} depth is falling and the oldest item is under 600s.',
          'The drain actions taken are logged with their effect.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-queue-lag-analyst',
      description:
        'Consumer lag over 50 means the pipeline is structurally under-provisioned, not just '
        + 'briefly behind; the analyst decides scale-up versus redesign.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.queue.depth', tenantId: 'tenant-default' } },
      condition: 'event.payload.consumerLag >= 50',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Consumer lag on {{event.payload.queueName}} is {{event.payload.consumerLag}} at depth '
          + '{{event.payload.depth}}. Analyze arrival versus processing rates and recommend: scale '
          + 'consumers, partition, or redesign the stage.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.queueName' },
        successCriteria: [
          'Arrival vs processing rates for {{event.payload.queueName}} are quantified.',
          'A scale-or-redesign recommendation is made with numbers.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-critical-alert-responder',
      description:
        'Critical alerts are the pager\'s highest stakes: route them to a responder that triages '
        + 'before humans finish reading the page.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'alert.raised', tenantId: 'tenant-default' } },
      condition: "event.payload.severity == 'critical'",
      render: {
        templateSlug: 'incident-responder',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Critical alert {{event.payload.alertName}} on {{event.payload.service}} (from '
          + '{{event.payload.source}}, {{event.payload.title}}). Triage it: confirm the signal, '
          + 'correlate with deploys and alerts, and either mitigate per {{event.payload.runbook}} or '
          + 'document why it is false.',
        contextPaths: { mission: 'event.payload.title', incident_context: 'event.payload.alertName' },
        successCriteria: [
          'A triage verdict for {{event.payload.alertName}} exists with evidence.',
          'Mitigation is in flight or a false-positive justification is recorded.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 20, maxActiveAgents: 8, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-warning-alert-analyst',
      description:
        'Warnings that do not page still deserve eyes — but analyst eyes, not on-call eyes; this '
        + 'rule is how warnings get triaged without waking anyone.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'alert.raised', tenantId: 'tenant-default' } },
      condition: "event.payload.severity == 'warning' and event.payload.pagesOnCall == false",
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Warning alert {{event.payload.alertName}} on {{event.payload.service}} fired without '
          + 'paging. Assess whether {{event.payload.title}} predicts a real failure and either open '
          + 'a ticket with the trend attached or close it as noise with a reason.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.service' },
        successCriteria: [
          'A ticket-or-noise decision for {{event.payload.alertName}} is recorded.',
          'The decision cites the metric trend, not a hunch.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-alert-dedup-flood-watch',
      description:
        'Alerts arriving with an empty dedup key will fan out unboundedly under a flap; the '
        + 'watcher catches the flood configuration error before it pages a hundred humans.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'alert.raised', tenantId: 'tenant-default' } },
      condition: 'len(event.payload.dedupKey) == 0',
      render: {
        templateSlug: 'watcher',
        overrides: [],
        instructionTemplate:
          'Alert {{event.payload.alertName}} on {{event.payload.service}} arrived with an EMPTY dedup '
          + 'key. Watch the alert stream: if {{event.payload.title}} is flapping, this rule will '
          + 'duplicate pages — flag the rule owner to fix the dedup key now.',
        contextPaths: { mission: 'event.payload.title', watch_scope: 'event.payload.alertName' },
        successCriteria: [
          'The dedup-key defect for {{event.payload.alertName}} is flagged to its owner.',
          'Flap volume during the watch is counted and reported.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-queue-depth-threshold',
      description:
        'A sustained platform queue.depth over 90k for two minutes is a systemic backlog no '
        + 'single event will report; the threshold rule watches the metric directly.',
      enabled: true,
      kind: 'threshold',
      match: {
        kind: 'threshold',
        threshold: { metric: 'queue.depth', comparator: '>', threshold: 90_000, sustainedMs: 120_000, resetThreshold: 50_000 },
      },
      condition: 'true',
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Platform queue.depth has held above 90000 for two minutes (now '
          + '{{metrics.queue_depth}}). Execute the global backlog runbook: expand consumer capacity, '
          + 'replay oldest first, and report the drain curve.',
        contextPaths: { mission: 'rule.description', runbook: 'rule.name' },
        successCriteria: [
          'queue.depth is falling when measured ten minutes later.',
          'The capacity added and the replay policy used are logged.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 900_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sre-error-budget-review-sweep',
      description:
        'Weekday 07:00 review of the rolling burn rate: anything above 1x gets a written '
        + 'analysis in the channel before standup, not after.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '0 7 * * mon-fri', timezone: 'UTC' } },
      condition: 'metrics.sre_burn_rate_avg > 1',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Morning error-budget review: rolling burn rate is {{metrics.sre_burn_rate_avg}}x. Produce '
          + 'the reliability standup brief: which SLOs are burning, top failure modes, and the '
          + 'recommended reliability work for the sprint.',
        contextPaths: { mission: 'rule.description', dataset: 'metrics.sre_burn_rate_avg' },
        successCriteria: [
          'The standup brief covers every SLO currently burning.',
          'Each top failure mode has a proposed owner.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'latency-p95-critical',
      description: 'Checkout p95 blows past 2s with moderate error-budget burn.',
      name: 'custom.metric.threshold_breached',
      priority: 'urgent',
      payload: {
        alertId: 'AL-9801',
        metric: 'latency.p95',
        currentValue: 2450,
        thresholdValue: 2000,
        window: '15m',
        service: 'checkout',
        slo: 'latency',
        errorBudgetBurn: 1.4,
        region: 'eu',
        runbook: 'rb-latency-p95',
        title: 'Checkout p95 latency breach',
      },
      mustMatch: ['sre-latency-p95-runner'],
      mustNotMatch: [
        'sre-error-budget-burn-analyst',
        'sre-saturation-capacity-runner',
        'sre-error-rate-slo-responder',
        'sre-borderline-breach-analyst',
      ],
    },
    {
      exampleId: 'error-rate-budget-burn',
      description: 'API error rate over the availability SLO while the budget burns at 3.1x.',
      name: 'custom.metric.threshold_breached',
      priority: 'urgent',
      payload: {
        alertId: 'AL-9802',
        metric: 'error.rate',
        currentValue: 6.2,
        thresholdValue: 5,
        window: '1h',
        service: 'api',
        slo: 'availability',
        errorBudgetBurn: 3.1,
        region: 'us',
        runbook: 'rb-error-budget',
        title: 'API error rate over SLO',
      },
      mustMatch: ['sre-error-budget-burn-analyst', 'sre-error-rate-slo-responder'],
      mustNotMatch: [
        'sre-latency-p95-runner',
        'sre-saturation-capacity-runner',
        'sre-borderline-breach-analyst',
      ],
    },
    {
      exampleId: 'cpu-saturation-hard',
      description: 'Search CPU saturated well past the floor — far from borderline.',
      name: 'custom.metric.threshold_breached',
      payload: {
        alertId: 'AL-9803',
        metric: 'cpu.utilization',
        currentValue: 91.5,
        thresholdValue: 85,
        window: '15m',
        service: 'search',
        slo: 'latency',
        errorBudgetBurn: 0.9,
        region: 'eu',
        runbook: 'rb-cpu-saturation',
        title: 'Search CPU saturated',
      },
      mustMatch: ['sre-saturation-capacity-runner'],
      mustNotMatch: [
        'sre-latency-p95-runner',
        'sre-error-budget-burn-analyst',
        'sre-error-rate-slo-responder',
        'sre-borderline-breach-analyst',
      ],
    },
    {
      exampleId: 'memory-pressure-borderline',
      description: 'Cache memory pressure barely over the floor — a genuine borderline breach.',
      name: 'custom.metric.threshold_breached',
      payload: {
        alertId: 'AL-9804',
        metric: 'memory.pressure',
        currentValue: 86.2,
        thresholdValue: 85,
        window: '5m',
        service: 'cache',
        slo: 'latency',
        errorBudgetBurn: 0.4,
        region: 'us',
        runbook: 'rb-memory-pressure',
        title: 'Cache memory pressure creep',
      },
      mustMatch: ['sre-saturation-capacity-runner', 'sre-borderline-breach-analyst'],
      mustNotMatch: [
        'sre-latency-p95-runner',
        'sre-error-budget-burn-analyst',
        'sre-error-rate-slo-responder',
      ],
    },
    {
      exampleId: 'prod-rollout-started',
      description: 'A production rollout starts at 5% canary — the watchdog goes up.',
      name: 'custom.deploy.started',
      payload: {
        deployId: 'DPL-5501',
        service: 'checkout',
        environment: 'prod',
        commit: 'a1b2c3d',
        actor: 'ci-bot',
        canaryPercent: 5,
        runbook: 'rb-prod-rollout',
        title: 'Checkout weekly rollout',
      },
      mustMatch: ['sre-prod-deploy-watchdog'],
      mustNotMatch: ['sre-canary-shift-gate'],
    },
    {
      exampleId: 'canary-shift-started',
      description: 'A canary deploy shifts to 30% traffic — the gate checks must run.',
      name: 'custom.deploy.started',
      payload: {
        deployId: 'DPL-5502',
        service: 'search',
        environment: 'canary',
        commit: 'e4f5g6h',
        actor: 'ci-bot',
        canaryPercent: 30,
        runbook: 'rb-canary-gates',
        title: 'Search ranking model rollout',
      },
      mustMatch: ['sre-canary-shift-gate'],
      mustNotMatch: ['sre-prod-deploy-watchdog'],
    },
    {
      exampleId: 'prod-deploy-failed-no-rollback',
      description: 'A payments deploy fails at canary analysis with customer impact and no auto-rollback.',
      name: 'custom.deploy.failed',
      priority: 'urgent',
      payload: {
        deployId: 'DPL-5503',
        service: 'payments',
        environment: 'prod',
        stage: 'canary-analysis',
        failureReason: 'health check timeout after canary analysis',
        rollbackAuto: false,
        customerImpact: true,
        durationSeconds: 420,
        runbook: 'rb-deploy-rollback',
        title: 'Payments rollout failed at canary',
      },
      mustMatch: [
        'sre-deploy-rollback-runner',
        'sre-deploy-impact-responder',
        'sre-deploy-long-failure-digest',
        'sre-deploy-flaky-cause-auditor',
      ],
      mustNotMatch: [],
    },
    {
      exampleId: 'staging-deploy-flaked',
      description: 'A staging deploy fails fast on a flaky test, auto-rolled back — no customer harm.',
      name: 'custom.deploy.failed',
      payload: {
        deployId: 'DPL-5504',
        service: 'search',
        environment: 'staging',
        stage: 'build',
        failureReason: 'unit test flake on shard 3',
        rollbackAuto: true,
        customerImpact: false,
        durationSeconds: 95,
        runbook: 'rb-ci-flakes',
        title: 'Staging rollout failed fast',
      },
      mustMatch: ['sre-deploy-flaky-cause-auditor'],
      mustNotMatch: [
        'sre-deploy-rollback-runner',
        'sre-deploy-impact-responder',
        'sre-deploy-long-failure-digest',
      ],
    },
    {
      exampleId: 'orders-queue-backlog',
      description: 'The orders.events queue is deep and old with heavy consumer lag.',
      name: 'custom.queue.depth',
      payload: {
        queueName: 'orders.events',
        depth: 14200,
        oldestItemSeconds: 880,
        consumerLag: 63,
        region: 'eu',
        runbook: 'rb-queue-drain',
        title: 'orders.events backlog growing',
      },
      mustMatch: ['sre-queue-backlog-runner', 'sre-queue-lag-analyst'],
      mustNotMatch: [],
    },
    {
      exampleId: 'critical-alert-paged',
      description: 'A critical checkout error-rate alert pages on-call with a healthy dedup key.',
      name: 'alert.raised',
      priority: 'urgent',
      payload: {
        alertId: 'AL-9901',
        alertName: 'CheckoutErrorRateHigh',
        severity: 'critical',
        source: 'prometheus',
        service: 'checkout',
        dedupKey: 'checkout-5xx',
        runbook: 'rb-checkout-errors',
        pagesOnCall: true,
        title: 'Checkout 5xx ratio critical',
      },
      mustMatch: ['sre-critical-alert-responder'],
      mustNotMatch: ['sre-warning-alert-analyst', 'sre-alert-dedup-flood-watch'],
    },
    {
      exampleId: 'warning-alert-empty-dedup',
      description: 'A disk warning with an empty dedup key — a paging-flood configuration defect.',
      name: 'alert.raised',
      payload: {
        alertId: 'AL-9902',
        alertName: 'DiskSpaceWarning',
        severity: 'warning',
        source: 'node-exporter',
        service: 'cache-01',
        dedupKey: '',
        runbook: 'rb-disk-pressure',
        pagesOnCall: false,
        title: 'Cache node disk 91%',
      },
      mustMatch: ['sre-warning-alert-analyst', 'sre-alert-dedup-flood-watch'],
      mustNotMatch: ['sre-critical-alert-responder'],
    },
  ],
};
