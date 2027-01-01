/**
 * triggers/packs/customer-support.ts — The Customer Support pack.
 *
 * Support-floor automation: ticket surges, escalations, CSAT drops and
 * churn-risk flags. The pack treats queues like capacity problems,
 * escalations like empathy problems, CSAT like an early-warning radar,
 * and churn flags like save-plays with money on the table.
 *
 * Event family payload contracts (full schema on every record):
 *
 *   custom.ticket.surge ::
 *     { queueId, channel ('chat'|'email'|'phone'|'social'),
 *       ticketsLast15m, baseline15m, avgHandleMinutes, languages:
 *       string[], topCategory, title }
 *   custom.ticket.escalated ::
 *     { ticketId, queueId, reason ('angry_customer'|'sla_breach'|
 *       'refund_denied'|'repeat_contact'|'legal_threat'), contactsCount,
 *       customerTier ('free'|'pro'|'enterprise'|'vip'), sentimentScore
 *       (0-100, low = angry), minutesInQueue, agentHandled: boolean,
 *       title }
 *   custom.csat.dropped ::
 *     { surveyWindow, channel, csatScore (0-5), prevScore, responseCount,
 *       driverCategory ('wait_time'|'resolution_quality'|
 *       'agent_behavior'|'billing'|'product_bug'), verbatims: string[],
 *       title }
 *   custom.churn.risk_flagged ::
 *     { accountId, customerTier, arrValue, riskScore, monthsRemaining,
 *       signals: string[], lastContactDays, hasOpenTickets: boolean,
 *       title }
 *
 * Stance: legal threats and high-ARR churn flags jump to P0; surges get '
 * + 'staffing plans, escalations get empathy drafts and case summaries,
 * CSAT cliffs get recovery plans with verbatim evidence. A weekday
 * morning queue sweep and a sustained chat-wait threshold keep the
 * customer-facing queue honest.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the customer-support domain. */
export const customerSupportPack: TriggerPack = {
  packId: 'customer-support',
  name: 'Customer Support Pack',
  description:
    'Support-floor automation over ticket surges, escalations, CSAT drops and churn flags: '
    + 'surges produce staffing and triage plans, angry escalations produce empathy response drafts '
    + 'grounded in case history, CSAT cliffs produce recovery plans with verbatim evidence, and '
    + 'high-ARR churn flags dispatch save-plays. The queue is treated as a system, not a queue.',
  domain: 'customer-support',
  tags: ['support', 'tickets', 'csat', 'churn', 'escalation', 'save-play'],
  rules: [
    {
      name: 'cs-surge-staffing-prioritizer',
      description:
        'Double the baseline and sixty-plus tickets in fifteen minutes means the queue is '
        + 'losing; the prioritizer reallocates humans before hold times make the news.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.ticket.surge', tenantId: 'tenant-default' } },
      condition: 'event.payload.ticketsLast15m >= event.payload.baseline15m * 2 and event.payload.ticketsLast15m >= 60',
      render: {
        templateSlug: 'prioritizer',
        overrides: [{ path: 'model.temperature', value: 0.15 }],
        instructionTemplate:
          'Queue {{event.payload.queueId}} is surging: {{event.payload.ticketsLast15m}} tickets in '
          + '15 minutes against a {{event.payload.baseline15m}} baseline ({{event.payload.title}}). '
          + 'Produce the staffing and triage plan: who moves where, what auto-resolves, and which '
          + 'categories get templated responses first.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.topCategory' },
        successCriteria: [
          'A staffing plan for {{event.payload.queueId}} names the reallocations and their owners.',
          'The top category gets a templated response within the plan.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 120_000, dedupWindowMs: 480_000, maxFiresPerMinute: 15, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-surge-phone-hold-prioritizer',
      description:
        'Twelve-plus-minute average handle on the phone channel is an abandonment spiral; the '
        + 'prioritizer rebuilds the call routing before callers hang up in bulk.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.ticket.surge', tenantId: 'tenant-default' } },
      condition: "event.payload.channel == 'phone' and event.payload.avgHandleMinutes >= 12",
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Phone queue {{event.payload.queueId}} averages {{event.payload.avgHandleMinutes}} minutes '
          + 'per handle during a surge. Rebuild the routing priorities: callback offers for long '
          + 'waiters, deflection to chat for simple categories, and the hold-time ceiling we will '
          + 'defend.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.topCategory' },
        successCriteria: [
          'A routing plan for {{event.payload.queueId}} includes callback and deflection rules.',
          'The hold-time ceiling is stated with the enforcement mechanism.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-surge-multilingual-explainer',
      description:
        'A surge spanning three-plus languages needs macros that do not read like machine '
        + 'translations; the explainer drafts category macros per language.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.ticket.surge', tenantId: 'tenant-default' } },
      condition: 'len(event.payload.languages) >= 3',
      render: {
        templateSlug: 'explainer',
        overrides: [{ path: 'model.temperature', value: 0.35 }],
        instructionTemplate:
          'Queue {{event.payload.queueId}} is surging across {{event.payload.languages}} on '
          + '{{event.payload.topCategory}}. Draft response macros per language for the top category: '
          + 'idiomatic, appropriately formal, and consistent on the core promise being made.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.topCategory' },
        successCriteria: [
          'Macros exist for every language in the surge with native-quality phrasing.',
          'All macros state the same core promise and timeline.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-surge-digest-writer',
      description:
        'A moderate surge below the staffing line still deserves a written digest — shift '
        + 'leads need the shape of the wave, not just its size.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.ticket.surge', tenantId: 'tenant-default' } },
      condition: 'event.payload.ticketsLast15m >= event.payload.baseline15m * 1.5 and event.payload.ticketsLast15m < 60',
      render: {
        templateSlug: 'summarizer',
        overrides: [],
        instructionTemplate:
          'Moderate surge in {{event.payload.queueId}}: {{event.payload.ticketsLast15m}} tickets '
          + 'vs a {{event.payload.baseline15m}} baseline. Write the shift digest: category mix, '
          + 'language mix, and whether the trend is cresting or building.',
        contextPaths: { mission: 'event.payload.title', source_material: 'event.payload.topCategory' },
        successCriteria: [
          'The digest covers category and language mix for the surge window.',
          'A cresting-or-building trend call is made with the numbers.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-escalation-legal-prioritizer',
      description:
        'A legal threat in a ticket starts a clock with real consequences; the prioritizer '
        + 'builds the response path to legal review immediately.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.ticket.escalated', tenantId: 'tenant-default' } },
      condition: "event.payload.reason == 'legal_threat'",
      render: {
        templateSlug: 'prioritizer',
        overrides: [{ path: 'model.temperature', value: 0.05 }],
        instructionTemplate:
          'Ticket {{event.payload.ticketId}} in {{event.payload.queueId}} contains a legal threat '
          + 'from a {{event.payload.customerTier}} customer. Build the response path NOW: legal '
          + 'review owner, evidence preservation on the ticket thread, and the do-not-respond '
          + 'instruction until legal clears the reply.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.customerTier' },
        successCriteria: [
          'Legal review owns {{event.payload.ticketId}} with a named owner.',
          'The thread is preserved and a hold-response is in place.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 5, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-escalation-empathy-explainer',
      description:
        'A paying customer at 25-or-lower sentiment has been hurt by us repeatedly; the '
        + 'empathy draft acknowledges the history specifically, not generically.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.ticket.escalated', tenantId: 'tenant-default' } },
      condition: "event.payload.sentimentScore <= 25 and event.payload.customerTier in ['pro', 'enterprise', 'vip']",
      render: {
        templateSlug: 'explainer',
        overrides: [{ path: 'model.temperature', value: 0.3 }],
        instructionTemplate:
          'Escalated ticket {{event.payload.ticketId}}: a {{event.payload.customerTier}} customer at '
          + 'sentiment {{event.payload.sentimentScore}} after {{event.payload.contactsCount}} contacts. '
          + 'Draft the empathy response: acknowledge the specific history, own the pattern (not just '
          + 'this ticket), and state what will be different — no template sympathy.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.customerTier' },
        successCriteria: [
          'The draft for {{event.payload.ticketId}} references the customer\'s actual history.',
          'Zero generic template phrases survive review.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-escalation-history-summarizer',
      description:
        'The fifth contact on one issue means the next agent needs the whole story in one '
        + 'screen or the customer repeats it — again.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.ticket.escalated', tenantId: 'tenant-default' } },
      condition: "event.payload.contactsCount >= 4 and event.payload.reason == 'repeat_contact'",
      render: {
        templateSlug: 'summarizer',
        overrides: [],
        instructionTemplate:
          'Ticket {{event.payload.ticketId}} escalated as a repeat contact — number '
          + '{{event.payload.contactsCount}}. Summarize the full case history in one screen: what '
          + 'was promised at each contact, what actually happened, and where the loop broke.',
        contextPaths: { mission: 'event.payload.title', source_material: 'event.payload.reason' },
        successCriteria: [
          'A one-screen case history for {{event.payload.ticketId}} covers every prior contact.',
          'The loop-breaking point is named explicitly.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-escalation-tier-sla-prioritizer',
      description:
        'Enterprise and VIP escalations aging thirty-plus minutes in queue carry contractual '
        + 'and relationship exposure; the prioritizer puts them at the front with a reason.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.ticket.escalated', tenantId: 'tenant-default' } },
      condition: "event.payload.customerTier in ['enterprise', 'vip'] and event.payload.minutesInQueue >= 30",
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Escalated {{event.payload.customerTier}} ticket {{event.payload.ticketId}} has aged '
          + '{{event.payload.minutesInQueue}} minutes in {{event.payload.queueId}}. Prioritize it to '
          + 'the front: the best available owner, the contractual SLA exposure, and the proactive '
          + 'status update to the customer while they wait.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.customerTier' },
        successCriteria: [
          '{{event.payload.ticketId}} is assigned to a named senior owner.',
          'The SLA exposure is quantified and a proactive update is sent.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 10, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-escalation-unhandled-summarizer',
      description:
        'An escalation nobody picked up for fifteen-plus minutes is a dropped ball with a '
        + 'timestamp; the summarizer documents it for the queue health review.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.ticket.escalated', tenantId: 'tenant-default' } },
      condition: 'event.payload.agentHandled == false and event.payload.minutesInQueue >= 15',
      render: {
        templateSlug: 'summarizer',
        overrides: [],
        instructionTemplate:
          'Escalated ticket {{event.payload.ticketId}} sat {{event.payload.minutesInQueue}} minutes '
          + 'with no agent attached. Summarize the drop for the queue health review: routing trail, '
          + 'notification failures, and the gap between escalation and first human touch.',
        contextPaths: { mission: 'event.payload.title', source_material: 'event.payload.reason' },
        successCriteria: [
          'The routing trail for {{event.payload.ticketId}} is reconstructed with timestamps.',
          'The notification failure (or its absence) is documented.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-csat-cliff-prioritizer',
      description:
        'A full-point CSAT drop to 2.5 or below is a cliff, not a drift; the prioritizer '
        + 'builds the recovery plan before the quarter eats it.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.csat.dropped', tenantId: 'tenant-default' } },
      condition: 'event.payload.csatScore <= 2.5 and event.payload.prevScore - event.payload.csatScore >= 1',
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'CSAT cliff on the {{event.payload.channel}} channel: {{event.payload.csatScore}} from a '
          + '{{event.payload.prevScore}} baseline over {{event.payload.surveyWindow}} '
          + '({{event.payload.responseCount}} responses, driver: {{event.payload.driverCategory}}). '
          + 'Build the recovery plan: root-cause the driver, name the fix owners, and define the '
          + 'score we commit to recovering by when.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.driverCategory' },
        successCriteria: [
          'A recovery plan for the {{event.payload.channel}} CSAT cliff names fix owners.',
          'A committed recovery score and date are stated.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-csat-small-sample-summarizer',
      description:
        'Low CSAT on under 100 responses is a signal, not a verdict; the summarizer frames it '
        + 'honestly so nobody over-steers on noise.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.csat.dropped', tenantId: 'tenant-default' } },
      condition: 'event.payload.responseCount < 100 and event.payload.csatScore <= 3',
      render: {
        templateSlug: 'summarizer',
        overrides: [],
        instructionTemplate:
          'CSAT at {{event.payload.csatScore}} on {{event.payload.channel}} rests on only '
          + '{{event.payload.responseCount}} responses (driver: {{event.payload.driverCategory}}). '
          + 'Write the small-sample note: what the signal could mean, its confidence bounds, and the '
          + 'watch criteria that would promote it to a real incident.',
        contextPaths: { mission: 'event.payload.title', source_material: 'event.payload.driverCategory' },
        successCriteria: [
          'The note states the confidence bounds of the {{event.payload.responseCount}}-response signal.',
          'Promotion-to-incident criteria are defined in numbers.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 3, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-csat-billing-explainer',
      description:
        'Billing-driven CSAT pain is usually a comprehension failure, not a defect; the '
        + 'explainer fixes what the invoice says before discounting the anger away.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.csat.dropped', tenantId: 'tenant-default' } },
      condition: "event.payload.driverCategory == 'billing' and event.payload.csatScore <= 3.5",
      render: {
        templateSlug: 'explainer',
        overrides: [{ path: 'model.temperature', value: 0.25 }],
        instructionTemplate:
          'CSAT on the {{event.payload.channel}} channel dropped to {{event.payload.csatScore}} with '
          + 'billing as the driver. Explain what customers cannot parse in the current invoice flow: '
          + 'the confusing line items, the proration surprises, and the plain-language rewrite that '
          + 'would prevent the tickets.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.channel' },
        successCriteria: [
          'Every confusing billing element is named with the tickets it generates.',
          'A plain-language invoice rewrite is proposed.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-csat-verbatim-mining',
      description:
        'Eight-plus verbatims in one CSAT window is free research; the summarizer clusters '
        + 'them into themes with counts so the fix targets reality.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.csat.dropped', tenantId: 'tenant-default' } },
      condition: 'len(event.payload.verbatims) >= 8',
      render: {
        templateSlug: 'summarizer',
        overrides: [],
        instructionTemplate:
          'CSAT window on {{event.payload.channel}} carries {{event.payload.verbatims}} verbatims. '
          + 'Cluster them into themes with counts, quote the strongest example per theme, and rank '
          + 'the themes by fix leverage rather than volume.',
        contextPaths: { mission: 'event.payload.title', source_material: 'event.payload.driverCategory' },
        successCriteria: [
          'Every verbatim lands in a named theme with a count.',
          'The theme ranking names the highest-leverage fix first.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-churn-high-arr-save-play',
      description:
        'A 70-plus risk score on a 50k-plus ARR account is revenue actively leaving; the '
        + 'save-play dispatches with the full account context attached.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.churn.risk_flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.riskScore >= 70 and event.payload.arrValue >= 50000',
      render: {
        templateSlug: 'prioritizer',
        overrides: [{ path: 'model.temperature', value: 0.15 }],
        instructionTemplate:
          'Churn save-play: account {{event.payload.accountId}} at risk score '
          + '{{event.payload.riskScore}} with {{event.payload.arrValue}} ARR and '
          + '{{event.payload.monthsRemaining}} months remaining (signals: {{event.payload.signals}}). '
          + 'Dispatch the save: the executive owner, the concession envelope, and the 48-hour '
          + 'contact deadline.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.signals' },
        successCriteria: [
          'A named executive owns the save-play for {{event.payload.accountId}}.',
          'The concession envelope and contact deadline are defined.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-churn-enterprise-exec-brief',
      description:
        'Enterprise accounts at 50-plus risk need an executive briefing, not a queue ticket; '
        + 'the explainer turns the signals into a one-page brief for the account VP.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.churn.risk_flagged', tenantId: 'tenant-default' } },
      condition: "event.payload.customerTier == 'enterprise' and event.payload.riskScore >= 50",
      render: {
        templateSlug: 'explainer',
        overrides: [],
        instructionTemplate:
          'Enterprise account {{event.payload.accountId}} flagged at risk {{event.payload.riskScore}} '
          + '({{event.payload.arrValue}} ARR, signals: {{event.payload.signals}}). Write the '
          + 'one-page executive brief: what changed, what the account is telling us, and the three '
          + 'moves the account VP should make this week.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.customerTier' },
        successCriteria: [
          'The brief for {{event.payload.accountId}} fits one page and names what changed.',
          'Three concrete moves are proposed with owners.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-churn-silent-account-summarizer',
      description:
        'Ninety-plus days of silence with no open tickets is the quietest churn signal there '
        + 'is; the summarizer drafts the re-engagement that does not feel like a marketing blast.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.churn.risk_flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.lastContactDays >= 90 and event.payload.hasOpenTickets == false',
      render: {
        templateSlug: 'summarizer',
        overrides: [],
        instructionTemplate:
          'Account {{event.payload.accountId}} has been silent {{event.payload.lastContactDays}} days '
          + 'with no open tickets (risk {{event.payload.riskScore}}, signals: {{event.payload.signals}}). '
          + 'Draft the re-engagement summary: what they used to use, what likely replaced it, and the '
          + 'human outreach note that opens a conversation instead of pitching.',
        contextPaths: { mission: 'event.payload.title', source_material: 'event.payload.accountId' },
        successCriteria: [
          'The summary contrasts past usage with current silence with data.',
          'The outreach draft reads as human, not as a campaign.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-chat-wait-threshold',
      description:
        'Chat p90 wait held over five minutes for two minutes is an abandonment factory; the '
        + 'threshold rule watches the wait directly and acts between surge events.',
      enabled: true,
      kind: 'threshold',
      match: {
        kind: 'threshold',
        threshold: { metric: 'cs.chat_wait_seconds_p90', comparator: '>', threshold: 300, sustainedMs: 120_000, resetThreshold: 120 },
      },
      condition: 'true',
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Chat p90 wait is {{metrics.cs_chat_wait_seconds_p90}} seconds and has held above 300 — customers '
          + 'are abandoning. Prioritize the intervention: pull agents from email, enable the '
          + 'deflection banner, and set the acceptable-wait line we defend for the rest of the shift.',
        contextPaths: { mission: 'rule.description', task_context: 'metrics.cs_chat_wait_seconds_p90' },
        successCriteria: [
          'The intervention plan names the agent moves and banner copy.',
          'A defended acceptable-wait line is posted to the floor.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 900_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'cs-morning-queue-sweep',
      description:
        'Weekday mornings at 07:30 the open-ticket count gets its sweep so the floor starts '
        + 'with a plan and the overnight backlog does not become folklore.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '30 7 * * mon-fri', timezone: 'UTC' } },
      condition: 'metrics.cs_open_tickets > 0',
      render: {
        templateSlug: 'summarizer',
        overrides: [],
        instructionTemplate:
          'Morning queue sweep: {{metrics.cs_open_tickets}} tickets are open. Summarize the '
          + 'overnight shape — what came in, what aged past SLA, and which three items the first '
          + 'shift should pull before anything else.',
        contextPaths: { mission: 'rule.description', source_material: 'metrics.cs_open_tickets' },
        successCriteria: [
          'The overnight summary covers arrivals and SLA-aged items.',
          'The first-shift pull list names exactly three items.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'billing-chat-surge',
      description: 'A billing chat surge at 2.5x baseline across four languages.',
      name: 'custom.ticket.surge',
      priority: 'urgent',
      payload: {
        queueId: 'q-billing',
        channel: 'chat',
        ticketsLast15m: 140,
        baseline15m: 55,
        avgHandleMinutes: 6,
        languages: ['en', 'de', 'fr', 'es'],
        topCategory: 'billing',
        title: 'Billing chat surge',
      },
      mustMatch: ['cs-surge-staffing-prioritizer', 'cs-surge-multilingual-explainer'],
      mustNotMatch: ['cs-surge-phone-hold-prioritizer', 'cs-surge-digest-writer'],
    },
    {
      exampleId: 'phone-hold-climb',
      description: 'A phone surge with fourteen-minute average handle time.',
      name: 'custom.ticket.surge',
      priority: 'urgent',
      payload: {
        queueId: 'q-retail',
        channel: 'phone',
        ticketsLast15m: 70,
        baseline15m: 30,
        avgHandleMinutes: 14,
        languages: ['en'],
        topCategory: 'shipping',
        title: 'Phone hold times climbing',
      },
      mustMatch: ['cs-surge-staffing-prioritizer', 'cs-surge-phone-hold-prioritizer'],
      mustNotMatch: ['cs-surge-multilingual-explainer', 'cs-surge-digest-writer'],
    },
    {
      exampleId: 'moderate-email-surge',
      description: 'A moderate returns surge — digest territory, below the staffing line.',
      name: 'custom.ticket.surge',
      payload: {
        queueId: 'q-returns',
        channel: 'email',
        ticketsLast15m: 45,
        baseline15m: 28,
        avgHandleMinutes: 8,
        languages: ['en', 'es'],
        topCategory: 'returns',
        title: 'Moderate returns surge',
      },
      mustMatch: ['cs-surge-digest-writer'],
      mustNotMatch: [
        'cs-surge-staffing-prioritizer',
        'cs-surge-phone-hold-prioritizer',
        'cs-surge-multilingual-explainer',
      ],
    },
    {
      exampleId: 'vip-legal-threat',
      description: 'A VIP escalation containing a legal threat, handled by an agent.',
      name: 'custom.ticket.escalated',
      priority: 'urgent',
      payload: {
        ticketId: 'TKT-88231',
        queueId: 'q-legal',
        reason: 'legal_threat',
        contactsCount: 3,
        customerTier: 'vip',
        sentimentScore: 18,
        minutesInQueue: 22,
        agentHandled: true,
        title: 'VIP legal threat escalation',
      },
      mustMatch: ['cs-escalation-legal-prioritizer', 'cs-escalation-empathy-explainer'],
      mustNotMatch: [
        'cs-escalation-history-summarizer',
        'cs-escalation-tier-sla-prioritizer',
        'cs-escalation-unhandled-summarizer',
      ],
    },
    {
      exampleId: 'repeat-contact-enterprise',
      description: 'A fifth contact from an enterprise customer, unhandled for 38 minutes.',
      name: 'custom.ticket.escalated',
      priority: 'urgent',
      payload: {
        ticketId: 'TKT-88232',
        queueId: 'q-billing',
        reason: 'repeat_contact',
        contactsCount: 5,
        customerTier: 'enterprise',
        sentimentScore: 40,
        minutesInQueue: 38,
        agentHandled: false,
        title: 'Fifth contact on one billing issue',
      },
      mustMatch: [
        'cs-escalation-history-summarizer',
        'cs-escalation-tier-sla-prioritizer',
        'cs-escalation-unhandled-summarizer',
      ],
      mustNotMatch: [
        'cs-escalation-legal-prioritizer',
        'cs-escalation-empathy-explainer',
      ],
    },
    {
      exampleId: 'phone-csat-cliff',
      description: 'Phone CSAT falling a full point with nine verbatims about hold times.',
      name: 'custom.csat.dropped',
      payload: {
        surveyWindow: '7d',
        channel: 'phone',
        csatScore: 2.1,
        prevScore: 3.9,
        responseCount: 340,
        driverCategory: 'wait_time',
        verbatims: [
          'waited 40 minutes then disconnected',
          'agent was kind but the hold music is torture',
          'three transfers, no resolution',
          'why is there no callback option',
          'gave up and used email instead',
          'hold time longer than my lunch break',
          'the callback never came',
          'asked twice for a supervisor, never got one',
          'resolved at last, after an hour of waiting',
        ],
        title: 'Phone CSAT cliff after hold-time spike',
      },
      mustMatch: ['cs-csat-cliff-prioritizer', 'cs-csat-verbatim-mining'],
      mustNotMatch: ['cs-csat-small-sample-summarizer', 'cs-csat-billing-explainer'],
    },
    {
      exampleId: 'billing-csat-small-sample',
      description: 'A small-sample billing-driven CSAT dip on email.',
      name: 'custom.csat.dropped',
      payload: {
        surveyWindow: '7d',
        channel: 'email',
        csatScore: 2.9,
        prevScore: 3.4,
        responseCount: 62,
        driverCategory: 'billing',
        verbatims: [
          'invoice makes no sense',
          'charged twice for one seat',
          'no one explains the proration',
          'billing page contradicts the invoice',
        ],
        title: 'Billing confusion driving email CSAT down',
      },
      mustMatch: ['cs-csat-small-sample-summarizer', 'cs-csat-billing-explainer'],
      mustNotMatch: ['cs-csat-cliff-prioritizer', 'cs-csat-verbatim-mining'],
    },
    {
      exampleId: 'enterprise-cooling',
      description: 'An enterprise account flagged at risk 64 with usage declining.',
      name: 'custom.churn.risk_flagged',
      payload: {
        accountId: 'ACCT-90121',
        customerTier: 'enterprise',
        arrValue: 240000,
        riskScore: 64,
        monthsRemaining: 9,
        signals: ['usage_decline', 'support_negativity', 'champion_left'],
        lastContactDays: 12,
        hasOpenTickets: true,
        title: 'Enterprise account cooling',
      },
      mustMatch: ['cs-churn-enterprise-exec-brief'],
      mustNotMatch: ['cs-churn-high-arr-save-play', 'cs-churn-silent-account-summarizer'],
    },
    {
      exampleId: 'pro-account-going-silent',
      description: 'A high-ARR pro account at risk 78 that has gone 120 days quiet.',
      name: 'custom.churn.risk_flagged',
      priority: 'urgent',
      payload: {
        accountId: 'ACCT-90155',
        customerTier: 'pro',
        arrValue: 88000,
        riskScore: 78,
        monthsRemaining: 5,
        signals: ['invoice_dispute', 'usage_decline'],
        lastContactDays: 120,
        hasOpenTickets: false,
        title: 'High-ARR pro account going silent',
      },
      mustMatch: ['cs-churn-high-arr-save-play', 'cs-churn-silent-account-summarizer'],
      mustNotMatch: ['cs-churn-enterprise-exec-brief'],
    },
  ],
};
