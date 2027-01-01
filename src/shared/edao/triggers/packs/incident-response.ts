/**
 * triggers/packs/incident-response.ts — The Incident Response pack.
 *
 * The on-call domain: pages, bridges, escalations and postmortems. The
 * pack wires the platform's first-class incident vocabulary
 * (`incident.opened`, `incident.resolved`) plus the pager/escalation
 * domain events (`custom.incident.escalated`,
 * `custom.incident.acknowledged`, `custom.page.sent`) into the
 * event-triggered spawning plane.
 *
 * Event family payload contracts (every example — and every producer a
 * operator wires — carries the FULL schema; conditions may therefore
 * reference any field without soft errors):
 *
 *   incident.opened ::
 *     { incidentId, severity ('sev1'..'sev5'), source, region, title,
 *       affectedServices: string[], customerFacing: boolean,
 *       autoRemediationAttempted: boolean, runbook: string | null }
 *   custom.incident.escalated ::
 *     { incidentId, fromSeverity, toSeverity, escalatedBy, minutesOpen,
 *       ackCount, title, runbook }
 *   custom.incident.acknowledged ::
 *     { incidentId, ackedBy, minutesToAck, severity, onCallCorrect,
 *       ackSlaMinutes, title }
 *   custom.page.sent ::
 *     { pageId, incidentId, target, channel ('phone'|'sms'|'push'|
 *       'email'), attempts, acknowledged, title, runbook }
 *   incident.resolved ::
 *     { incidentId, resolution, severity, minutesOpen,
 *       customerImpactMinutes, postmortemReady, region, title }
 *
 * Stance: sev1/sev2 get responders and watchers immediately, customer-
 * facing incidents get a comms author, unacknowledged escalations get a
 * backup pager, and sev1/sev2 resolutions get a postmortem author plus
 * an impact-claim verifier. Two cron sweeps age the open-incident board
 * and chase the postmortem backlog.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the incident-response domain. */
export const incidentResponsePack: TriggerPack = {
  packId: 'incident-response',
  name: 'Incident Response Pack',
  description:
    'Production on-call automation for the incident lifecycle: bridge commanders for sev1, '
    + 'responders for sev2, status-page comms for customer-facing impact, escalation and '
    + 'paging follow-ups, and postmortem authoring on resolve. Rules are tenant-scoped to '
    + 'tenant-default and render into the responder, doc-writer, watcher, analyst and '
    + 'verifier archetypes.',
  domain: 'incident-management',
  tags: ['incident', 'oncall', 'paging', 'postmortem', 'sev1', 'escalation'],
  rules: [
    {
      name: 'incident-sev1-bridge',
      description:
        'A sev1 declaration is an all-hands moment: spawn the bridge commander immediately '
        + 'so the incident has an owner before the first human joins the call.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'incident.opened', tenantId: 'tenant-default' } },
      condition: "event.payload.severity == 'sev1'",
      render: {
        templateSlug: 'incident-responder',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Take command of sev1 incident {{event.payload.incidentId}} ("{{event.payload.title}}") '
          + 'in region {{event.payload.region}}: open the bridge, drive the timeline, and coordinate '
          + 'remediation across {{event.payload.affectedServices}}.',
        contextPaths: { mission: 'event.payload.title', incident_context: 'event.payload.incidentId' },
        successCriteria: [
          'Bridge is open for {{event.payload.incidentId}} with a named commander.',
          'Timeline entries exist for every remediation action attempted.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 30, maxActiveAgents: 8, maxPending: 10 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-sev2-responder',
      description:
        'Sev2 incidents degrade customers but do not stop them; a single responder with the '
        + 'linked runbook usually resolves them without a full bridge.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'incident.opened', tenantId: 'tenant-default' } },
      condition: "event.payload.severity == 'sev2'",
      render: {
        templateSlug: 'incident-responder',
        overrides: [{ path: 'model.temperature', value: 0.2 }],
        instructionTemplate:
          'Own sev2 incident {{event.payload.incidentId}} ("{{event.payload.title}}") in region '
          + '{{event.payload.region}}: run the linked runbook, mitigate, and report ETA to recovery.',
        contextPaths: { mission: 'event.payload.title', incident_context: 'event.payload.incidentId' },
        successCriteria: [
          'Mitigation for {{event.payload.incidentId}} is applied or a rollback is in flight.',
          'Recovery ETA is posted to the incident channel.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 12, maxActiveAgents: 6, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-customer-comms-writer',
      description:
        'Customer-facing sev1–sev3 incidents need a public status update within minutes; the '
        + 'comms writer drafts it from the incident record while responders work.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'incident.opened', tenantId: 'tenant-default' } },
      condition: "event.payload.customerFacing == true and event.payload.severity in ['sev1', 'sev2', 'sev3']",
      render: {
        templateSlug: 'doc-writer',
        overrides: [],
        instructionTemplate:
          'Draft the initial status-page update for customer-facing incident {{event.payload.incidentId}} '
          + '("{{event.payload.title}}", region {{event.payload.region}}): what is broken, who is '
        + 'affected, and what we are doing — no ETA guesses yet.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.region' },
        successCriteria: [
          'A publish-ready status update exists for {{event.payload.incidentId}}.',
          'The draft states impact scope without inventing a root cause.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-multi-service-triage',
      description:
        'When an incident touches three or more services, remediation order matters more than '
        + 'speed; a prioritizer ranks the blast radius so the responder does not guess.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'incident.opened', tenantId: 'tenant-default' } },
      condition: 'len(event.payload.affectedServices) >= 3',
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Rank the {{event.payload.affectedServices}} services implicated by incident '
          + '{{event.payload.incidentId}} ("{{event.payload.title}}") by customer impact and '
          + 'remediation leverage, and propose a first-hour attack order.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.affectedServices' },
        successCriteria: [
          'An ordered remediation plan covers every affected service of {{event.payload.incidentId}}.',
          'The top two entries name a concrete action each.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-monitor-enrichment',
      description:
        'Synthetic-monitor detections that failed auto-remediation arrive without context; an '
        + 'analyst attaches recent telemetry so the responder starts from evidence, not vibes.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'incident.opened', tenantId: 'tenant-default' } },
      condition: "lower(event.payload.source) == 'synthetic-monitor' and not event.payload.autoRemediationAttempted",
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.15 }],
        instructionTemplate:
          'Enrich incident {{event.payload.incidentId}} ("{{event.payload.title}}") opened by '
          + '{{event.payload.source}} without auto-remediation: pull the recent metric window for '
          + '{{event.payload.affectedServices}} and summarize what changed.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.source' },
        successCriteria: [
          'A before/after telemetry summary is attached to {{event.payload.incidentId}}.',
          'The summary names the metric that moved first.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 2_700_000, maxFiresPerMinute: 5, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-missing-runbook-drafter',
      description:
        'An incident with no linked runbook is a repeated tax on every future responder; the '
        + 'drafter captures what worked while the memory is fresh.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'incident.opened', tenantId: 'tenant-default' } },
      condition: 'not has(event.payload.runbook)',
      render: {
        templateSlug: 'doc-writer',
        overrides: [{ path: 'model.temperature', value: 0.3 }],
        instructionTemplate:
          'Incident {{event.payload.incidentId}} ("{{event.payload.title}}") has no runbook. Draft '
          + 'a first-response runbook skeleton for this class of failure in region '
          + '{{event.payload.region}} so the next on-call is not starting blind.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.region' },
        successCriteria: [
          'A runbook draft for the {{event.payload.title}} failure class exists.',
          'The draft lists detection, triage and mitigation sections.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 3, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-eu-degradation-watcher',
      description:
        'EU outages carry GDPR-scoped data-residency handling and a separate regulator '
        + 'escalation path; a watcher keeps a rolling eye on the region while degraded.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'incident.opened', tenantId: 'tenant-default' } },
      condition: "event.payload.region == 'eu' and event.payload.severity in ['sev1', 'sev2']",
      render: {
        templateSlug: 'watcher',
        overrides: [{ path: 'quotas.maxLifetimeMs', value: 7_200_000 }],
        instructionTemplate:
          'Watch region eu while incident {{event.payload.incidentId}} ("{{event.payload.title}}") '
          + 'is degraded: track whether impact spreads beyond {{event.payload.affectedServices}} '
          + 'and flag any data-residency concern immediately.',
        contextPaths: { mission: 'event.payload.title', watch_scope: 'event.payload.region' },
        successCriteria: [
          'A spread/no-spread verdict is posted for {{event.payload.incidentId}}.',
          'Any residency concern is escalated with a named contact.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-escalation-sev1-commander',
      description:
        'An escalation that lands on sev1 means the first responder could not contain it; the '
        + 'commander takes the bridge with the escalation history in hand.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.incident.escalated', tenantId: 'tenant-default' } },
      condition: "event.payload.toSeverity == 'sev1'",
      render: {
        templateSlug: 'incident-responder',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Incident {{event.payload.incidentId}} escalated from {{event.payload.fromSeverity}} to '
          + '{{event.payload.toSeverity}} after {{event.payload.minutesOpen}} minutes. Assume bridge '
          + 'command, follow {{event.payload.runbook}}, and reset the response plan.',
        contextPaths: { mission: 'event.payload.title', incident_context: 'event.payload.incidentId' },
        successCriteria: [
          'Bridge command for {{event.payload.incidentId}} is re-established with the escalation noted.',
          'A new recovery plan reflects the escalated severity.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-escalation-unack-backup',
      description:
        'Escalating with zero acknowledgements ten minutes in means the human page was lost; '
        + 'the ops runner walks the escalation tree to the next human.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.incident.escalated', tenantId: 'tenant-default' } },
      condition: 'event.payload.ackCount == 0 and event.payload.minutesOpen >= 10',
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Incident {{event.payload.incidentId}} ("{{event.payload.title}}") has been open '
          + '{{event.payload.minutesOpen}} minutes with zero acknowledgements. Execute the backup '
          + 'paging path from {{event.payload.runbook}} and confirm a human owns the page.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'The secondary on-call for {{event.payload.incidentId}} is paged and confirms receipt.',
          'The escalation-tree step taken is logged on the incident.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-escalation-ladder-analyst',
      description:
        'Escalation events that do not change the severity level are ladder abuse — noise that '
        + 'hides real escalations; the analyst mines who keeps re-paging and why.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.incident.escalated', tenantId: 'tenant-default' } },
      condition: 'event.payload.fromSeverity == event.payload.toSeverity',
      render: {
        templateSlug: 'insight-miner',
        overrides: [{ path: 'model.temperature', value: 0.4 }],
        instructionTemplate:
          'Incident {{event.payload.incidentId}} was "escalated" by {{event.payload.escalatedBy}} '
          + 'without leaving severity {{event.payload.toSeverity}}. Mine the escalation history for '
          + 'level-keeping re-pages and propose a paging-hygiene fix.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.escalatedBy' },
        successCriteria: [
          'The report names the repeat re-pager for {{event.payload.incidentId}}.',
          'A concrete paging-policy change is proposed.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 7_200_000, maxFiresPerMinute: 2, maxActiveAgents: 2, maxPending: 2 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-slow-ack-auditor',
      description:
        'Acknowledgement slower than fifteen minutes breaches the response SLA on paper; the '
        + 'auditor assembles the trail before the review asks for it.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.incident.acknowledged', tenantId: 'tenant-default' } },
      condition: 'event.payload.minutesToAck > 15',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Incident {{event.payload.incidentId}} ("{{event.payload.title}}") was acknowledged by '
          + '{{event.payload.ackedBy}} after {{event.payload.minutesToAck}} minutes against a '
          + '{{event.payload.ackSlaMinutes}}-minute SLA. Assemble the response-time audit trail and '
          + 'name the bottleneck.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.ackSlaMinutes' },
        successCriteria: [
          'The audit trail for {{event.payload.incidentId}} covers page, receipt and ack timestamps.',
          'The bottleneck stage is named with evidence.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-wrong-responder-explainer',
      description:
        'When the ack came from someone outside the on-call rotation, routing is broken; the '
        + 'explainer tells the human what the pager should have done and where it diverged.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.incident.acknowledged', tenantId: 'tenant-default' } },
      condition: 'event.payload.onCallCorrect == false',
      render: {
        templateSlug: 'explainer',
        overrides: [{ path: 'model.temperature', value: 0.25 }],
        instructionTemplate:
          'Incident {{event.payload.incidentId}} ("{{event.payload.title}}") was acknowledged by '
          + '{{event.payload.ackedBy}}, who is not the paged on-call. Explain the paging-routing '
          + 'chain in plain language and where it diverged for this {{event.payload.severity}} incident.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.ackedBy' },
        successCriteria: [
          'The routing chain for {{event.payload.incidentId}} is explained step by step.',
          'The divergence point names the misconfigured hop.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-page-unack-escalation',
      description:
        'Two unacknowledged page attempts mean the primary is unreachable; the ops runner '
        + 'escalates to the secondary before the incident ages out of its SLA.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.page.sent', tenantId: 'tenant-default' } },
      condition: 'event.payload.acknowledged == false and event.payload.attempts >= 2',
      render: {
        templateSlug: 'ops-runner',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Page {{event.payload.pageId}} for incident {{event.payload.incidentId}} has '
          + '{{event.payload.attempts}} unacknowledged attempts to {{event.payload.target}} via '
          + '{{event.payload.channel}}. Escalate per {{event.payload.runbook}} and confirm the '
          + 'secondary answers.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'The secondary responder for {{event.payload.incidentId}} acknowledges within the window.',
          'The escalation decision is recorded against page {{event.payload.pageId}}.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 30, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-page-storm-watcher',
      description:
        'Three or more phone attempts at one target is a storm — either the number is dead or '
        + 'the human is; a watcher tracks whether the paging system itself is the incident.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.page.sent', tenantId: 'tenant-default' } },
      condition: "event.payload.channel == 'phone' and event.payload.attempts >= 3",
      render: {
        templateSlug: 'watcher',
        overrides: [],
        instructionTemplate:
          'Phone page {{event.payload.pageId}} has hit {{event.payload.attempts}} attempts on '
          + '{{event.payload.target}} for incident {{event.payload.incidentId}}. Watch the paging '
          + 'pipeline health and flag a paging-system incident if delivery keeps failing.',
        contextPaths: { mission: 'event.payload.title', watch_scope: 'event.payload.target' },
        successCriteria: [
          'A delivery-health verdict for {{event.payload.pageId}} is posted.',
          'A paging-system incident is opened when delivery is the failure.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 5, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-postmortem-author',
      description:
        'Resolving a sev1 or sev2 obligates a postmortem; the author drafts it from the '
        + 'resolution record the moment the incident closes, while context is still cheap.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'incident.resolved', tenantId: 'tenant-default' } },
      condition: "event.payload.severity in ['sev1', 'sev2']",
      render: {
        templateSlug: 'doc-writer',
        overrides: [{ path: 'model.temperature', value: 0.2 }],
        instructionTemplate:
          'Write the postmortem for {{event.payload.severity}} incident {{event.payload.incidentId}} '
          + '("{{event.payload.title}}", resolved via "{{event.payload.resolution}}" after '
          + '{{event.payload.minutesOpen}} minutes): timeline, contributing factors, and action items '
          + 'with owners.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.region' },
        successCriteria: [
          'A blameless postmortem for {{event.payload.incidentId}} exists with a full timeline.',
          'Every action item has an owner and a date.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-impact-claim-verifier',
      description:
        'Resolutions claiming thirty-plus minutes of customer impact owe finance and support a '
        + 'verified number; the verifier checks the claim against the evidence before it spreads.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'incident.resolved', tenantId: 'tenant-default' } },
      condition: 'event.payload.customerImpactMinutes >= 30',
      render: {
        templateSlug: 'qa-verifier',
        overrides: [],
        instructionTemplate:
          'Incident {{event.payload.incidentId}} claims {{event.payload.customerImpactMinutes}} '
          + 'minutes of customer impact (resolution: "{{event.payload.resolution}}"). Verify the '
          + 'impact figure against telemetry and support tickets, and mark it confirmed or corrected.',
        contextPaths: { mission: 'event.payload.title', acceptance_criteria: 'event.payload.resolution' },
        successCriteria: [
          'The {{event.payload.customerImpactMinutes}}-minute impact claim is confirmed or corrected.',
          'The verdict cites the specific telemetry used.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 4, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-open-aging-sweep',
      description:
        'Every thirty minutes, any incident still on the board gets a triage pass: aging '
        + 'incidents are the ones that quietly breach their SLAs.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '*/30 * * * *', timezone: 'UTC' } },
      condition: 'metrics.incident_open_count > 0',
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Sweep the open-incident board (currently {{metrics.incident_open_count}} incidents): '
          + 'rank them by severity, age and customer impact, and flag anything that has gone quiet.',
        contextPaths: { mission: 'rule.description', task_context: 'metrics.incident_open_count' },
        successCriteria: [
          'Every open incident has a freshness verdict on its last timeline entry.',
          'Quiet incidents older than one hour are flagged for escalation.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 2, maxActiveAgents: 2, maxPending: 2 },
      tenantId: 'tenant-default',
    },
    {
      name: 'incident-postmortem-backlog-scan',
      description:
        'Weekday mornings at 09:00 the postmortem backlog gets chased; unreviewed postmortems '
        + 'are how the same sev1 happens twice.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '0 9 * * mon-fri', timezone: 'UTC' } },
      condition: 'metrics.incident_postmortems_pending > 0',
      render: {
        templateSlug: 'doc-writer',
        overrides: [],
        instructionTemplate:
          'Chase the postmortem backlog ({{metrics.incident_postmortems_pending}} pending): list '
          + 'the incidents closed without a completed postmortem and draft the missing ones.',
        contextPaths: { mission: 'rule.description', audience: 'metrics.incident_postmortems_pending' },
        successCriteria: [
          'Every pending postmortem has a draft or a named owner chasing it.',
          'The backlog list is posted to the incident-review channel.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'sev1-checkout-outage',
      description: 'A sev1 customer-facing checkout outage across three services with no runbook.',
      name: 'incident.opened',
      priority: 'urgent',
      payload: {
        incidentId: 'INC-2214',
        severity: 'sev1',
        source: 'synthetic-monitor',
        region: 'eu',
        title: 'Checkout 500s on order submit',
        affectedServices: ['checkout', 'payments', 'ledger'],
        customerFacing: true,
        autoRemediationAttempted: true,
        runbook: null,
      },
      mustMatch: [
        'incident-sev1-bridge',
        'incident-customer-comms-writer',
        'incident-multi-service-triage',
        'incident-missing-runbook-drafter',
        'incident-eu-degradation-watcher',
      ],
      mustNotMatch: ['incident-sev2-responder', 'incident-monitor-enrichment'],
    },
    {
      exampleId: 'sev2-api-latency',
      description: 'A sev2 API latency regression caught by the synthetic monitor, auto-remediation not yet tried.',
      name: 'incident.opened',
      payload: {
        incidentId: 'INC-3307',
        severity: 'sev2',
        source: 'synthetic-monitor',
        region: 'apac',
        title: 'API p99 above 1.5s on edge',
        affectedServices: ['api-edge', 'api-core'],
        customerFacing: false,
        autoRemediationAttempted: false,
        runbook: 'rb-api-latency',
      },
      mustMatch: ['incident-sev2-responder', 'incident-monitor-enrichment'],
      mustNotMatch: [
        'incident-sev1-bridge',
        'incident-customer-comms-writer',
        'incident-multi-service-triage',
        'incident-missing-runbook-drafter',
        'incident-eu-degradation-watcher',
      ],
    },
    {
      exampleId: 'sev4-canary-blip',
      description: 'A quiet sev4 canary blip that auto-remediation already absorbed — nothing should spawn.',
      name: 'incident.opened',
      payload: {
        incidentId: 'INC-3308',
        severity: 'sev4',
        source: 'canary-check',
        region: 'us',
        title: 'Canary latency blip on search',
        affectedServices: ['canary'],
        customerFacing: false,
        autoRemediationAttempted: true,
        runbook: 'rb-canary-latency',
      },
      mustMatch: [],
      mustNotMatch: [
        'incident-sev1-bridge',
        'incident-sev2-responder',
        'incident-customer-comms-writer',
        'incident-multi-service-triage',
        'incident-monitor-enrichment',
        'incident-missing-runbook-drafter',
        'incident-eu-degradation-watcher',
      ],
    },
    {
      exampleId: 'escalation-to-sev1-unacked',
      description: 'A sev2 incident escalated to sev1 after twelve unacknowledged minutes.',
      name: 'custom.incident.escalated',
      priority: 'urgent',
      payload: {
        incidentId: 'INC-2214',
        fromSeverity: 'sev2',
        toSeverity: 'sev1',
        escalatedBy: 'auto-policy',
        minutesOpen: 12,
        ackCount: 0,
        title: 'Checkout outage escalation',
        runbook: 'rb-sev1-command',
      },
      mustMatch: ['incident-escalation-sev1-commander', 'incident-escalation-unack-backup'],
      mustNotMatch: ['incident-escalation-ladder-analyst'],
    },
    {
      exampleId: 'escalation-ladder-noise',
      description: 'A human re-paged without changing the severity level — ladder abuse, not an escalation.',
      name: 'custom.incident.escalated',
      payload: {
        incidentId: 'INC-3309',
        fromSeverity: 'sev3',
        toSeverity: 'sev3',
        escalatedBy: 'human-oncall',
        minutesOpen: 4,
        ackCount: 2,
        title: 'Re-page without level change',
        runbook: 'rb-triage',
      },
      mustMatch: ['incident-escalation-ladder-analyst'],
      mustNotMatch: ['incident-escalation-sev1-commander', 'incident-escalation-unack-backup'],
    },
    {
      exampleId: 'resolved-sev1-high-impact',
      description: 'A sev1 resolved by failover after 94 minutes with 41 minutes of claimed customer impact.',
      name: 'incident.resolved',
      payload: {
        incidentId: 'INC-2214',
        resolution: 'failover to standby region',
        severity: 'sev1',
        minutesOpen: 94,
        customerImpactMinutes: 41,
        postmortemReady: false,
        region: 'eu',
        title: 'Checkout 500s on order submit',
      },
      mustMatch: ['incident-postmortem-author', 'incident-impact-claim-verifier'],
      mustNotMatch: [],
    },
    {
      exampleId: 'page-storm-primary',
      description: 'Three unacknowledged phone attempts at the primary on-call for an open sev1.',
      name: 'custom.page.sent',
      priority: 'urgent',
      payload: {
        pageId: 'PG-881',
        incidentId: 'INC-2214',
        target: 'oncall-primary',
        channel: 'phone',
        attempts: 3,
        acknowledged: false,
        title: 'Primary on-call unacknowledged',
        runbook: 'rb-escalation-tree',
      },
      mustMatch: ['incident-page-unack-escalation', 'incident-page-storm-watcher'],
      mustNotMatch: [],
    },
    {
      exampleId: 'slow-wrong-ack',
      description: 'An incident acknowledged after 22 minutes by someone outside the on-call rotation.',
      name: 'custom.incident.acknowledged',
      payload: {
        incidentId: 'INC-2214',
        ackedBy: 'dev-lead',
        minutesToAck: 22,
        severity: 'sev2',
        onCallCorrect: false,
        ackSlaMinutes: 15,
        title: 'Checkout 500s on order submit',
      },
      mustMatch: ['incident-slow-ack-auditor', 'incident-wrong-responder-explainer'],
      mustNotMatch: [],
    },
  ],
};
