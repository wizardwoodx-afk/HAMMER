/**
 * triggers/packs/fintech-fraud.ts — The Fintech Fraud pack.
 *
 * Trust-and-safety automation for a payments platform: flagged
 * transactions, account freezes, stolen-card reports and KYC screening
 * alerts. Every rule exists because a compliance or fraud-ops team has a
 * written procedure for exactly this signal; the agents assemble the
 * case, size the exposure and mine the pattern while human reviewers
 * keep the decision rights.
 *
 * Event family payload contracts (full schema on every record):
 *
 *   custom.transaction.flagged ::
 *     { transactionId, accountId, amount, currency, merchantCategory
 *       ('travel'|'electronics'|'gambling'|'grocery'|'crypto'|'luxury'),
 *       merchantCountry, homeCountry, velocityHour, velocityDay,
 *       nightWindow: boolean, deviceTrust ('trusted'|'known'|'new'|
 *       'rooted'), watchlistHit: boolean, score, regulation, title }
 *   custom.account.frozen ::
 *     { accountId, freezeReason ('velocity'|'watchlist'|'chargeback'|
 *       'manual'|'kyc'), balanceAtFreeze, jointHolders, automated,
 *       reviewedWithinSla: boolean, regulation, title }
 *   custom.card.stolen_reported ::
 *     { cardId, accountId, reportSource ('app'|'phone'|'police'),
 *       lastTxnId, lastTxnMinutesAgo, crossBorderLast24h: boolean,
 *       counterfeitSuspected: boolean, regulation, title }
 *   custom.kyc.alert ::
 *     { accountId, alertType ('pep_hit'|'sanctions_hit'|'doc_mismatch'|
 *       'address_risk'|'age_anomaly'), riskScore, countryRisk ('high'|
 *       'medium'|'low'), docConfidence, regulation, title }
 *
 * Stance: watchlist and sanctions hits are P0 case files; high-value and
 * night-velocity flags get audited; mid-band flags get cheap analyst
 * triage; freezes get SLA and exposure checks. An overnight recap cron
 * and a sustained chargeback-ratio threshold rule watch the aggregate
 * signals single events never show.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the fintech fraud domain. */
export const fintechFraudPack: TriggerPack = {
  packId: 'fintech-fraud',
  name: 'Fintech Fraud Pack',
  description:
    'Fraud-ops and compliance automation over flagged transactions, account freezes, stolen-card '
    + 'reports and KYC alerts: auditors build regulatory case files, analysts size exposure and '
    + 'triage mid-band flags, and insight miners chase velocity and ramp patterns across events. '
    + 'Agents assemble evidence; humans keep the block/allow decision rights.',
  domain: 'trust-and-safety',
  tags: ['fraud', 'fintech', 'aml', 'kyc', 'velocity', 'chargeback', 'compliance'],
  rules: [
    {
      name: 'fraud-high-value-audit',
      description:
        'Any flagged transaction at 10k or above crosses the mandatory-review line in every '
        + 'AML program; the auditor opens the case file before the money moves twice.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.transaction.flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.amount >= 10000',
      render: {
        templateSlug: 'auditor',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Transaction {{event.payload.transactionId}} on account {{event.payload.accountId}} is '
          + 'flagged at {{event.payload.currency}} {{event.payload.amount}} — over the mandatory '
          + 'review line. Open the {{event.payload.regulation}} case file: counterparty, source of '
          + 'funds, and a hold/release recommendation.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.regulation' },
        successCriteria: [
          'A case file for {{event.payload.transactionId}} exists with counterparty and source-of-funds sections.',
          'A hold or release recommendation is recorded with its reasoning.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 20, maxActiveAgents: 8, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-geo-mismatch-analyst',
      description:
        'A flagged purchase far from the cardholder\'s home country is the classic location '
        + 'mismatch; the analyst confirms travel versus takeover before the manual review queue grows.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.transaction.flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.merchantCountry != event.payload.homeCountry and event.payload.amount >= 500',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Transaction {{event.payload.transactionId}} was flagged for geo mismatch: '
          + '{{event.payload.merchantCountry}} merchant against a {{event.payload.homeCountry}} '
          + 'cardholder, {{event.payload.currency}} {{event.payload.amount}}. Analyze the account\'s '
          + 'recent travel and device history: plausible travel or account takeover?',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.merchantCategory' },
        successCriteria: [
          'A travel-or-takeover verdict for {{event.payload.transactionId}} cites device and location history.',
          'The verdict is posted to the fraud review queue.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-night-velocity-audit',
      description:
        'Six-plus transactions inside the overnight window is the hours nobody legitimately '
        + 'shops; the auditor assembles the sequence and recommends account-level action.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.transaction.flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.nightWindow == true and event.payload.velocityHour >= 6',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Account {{event.payload.accountId}} shows {{event.payload.velocityHour}} flagged '
          + 'transactions inside the night window (latest: {{event.payload.transactionId}}). Assemble '
          + 'the overnight sequence under {{event.payload.regulation}} and recommend per-transaction '
          + 'holds or an account freeze.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.regulation' },
        successCriteria: [
          'The overnight transaction sequence for {{event.payload.accountId}} is assembled in order.',
          'A per-account action recommendation is recorded.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 12, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-crypto-ramp-mining',
      description:
        'High-score crypto purchases are the on-ramp leg of wash and mule patterns; the miner '
        + 'looks for the ramp shape across the account\'s history instead of judging one txn.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.transaction.flagged', tenantId: 'tenant-default' } },
      condition: "event.payload.merchantCategory == 'crypto' and event.payload.score >= 70",
      render: {
        templateSlug: 'insight-miner',
        overrides: [{ path: 'model.temperature', value: 0.35 }],
        instructionTemplate:
          'Transaction {{event.payload.transactionId}} (score {{event.payload.score}}) is a flagged '
          + 'crypto on-ramp on account {{event.payload.accountId}}. Mine the account\'s purchase '
          + 'history for ramp-then-drain patterns and report whether this fits the known mule shape.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.merchantCategory' },
        successCriteria: [
          'A ramp-pattern verdict for {{event.payload.accountId}} is produced with the history chart.',
          'Known-pattern matches name the pattern explicitly.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-rooted-device-forensics',
      description:
        'A payment from a rooted device is a compromised-endpoint signal no amount of password '
        + 'hygiene fixes; the analyst fingerprints the device and recommends session hygiene.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.transaction.flagged', tenantId: 'tenant-default' } },
      condition: "event.payload.deviceTrust == 'rooted'",
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Transaction {{event.payload.transactionId}} came from a ROOTED device on account '
          + '{{event.payload.accountId}}. Produce the device forensics summary: how long this device '
          + 'has been seen, what else it touched, and whether session tokens should be revoked.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.deviceTrust' },
        successCriteria: [
          'A device history summary for {{event.payload.transactionId}} exists.',
          'A token-revocation recommendation is made with reasoning.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-watchlist-case-builder',
      description:
        'A watchlist hit is a regulatory clock: the case file must exist with timestamps the '
        + 'moment the hit lands, whatever the review concludes later.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.transaction.flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.watchlistHit == true',
      render: {
        templateSlug: 'auditor',
        overrides: [{ path: 'model.temperature', value: 0.05 }],
        instructionTemplate:
          'Transaction {{event.payload.transactionId}} (account {{event.payload.accountId}}, score '
          + '{{event.payload.score}}) carries a WATCHLIST hit. Open the {{event.payload.regulation}} '
          + 'case file immediately: hit details, match confidence, blocking obligation and the '
          + 'review deadline.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.regulation' },
        successCriteria: [
          'A watchlist case file for {{event.payload.transactionId}} exists with match confidence.',
          'The regulatory review deadline is computed and recorded.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 30, maxActiveAgents: 8, maxPending: 10 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-mid-band-triage',
      description:
        'The 1k–10k band with a raised score is where review queues die; cheap analyst triage '
        + 'keeps the queue moving without lowering the flag threshold.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.transaction.flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.amount >= 1000 and event.payload.amount < 10000 and event.payload.score >= 50',
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.2 }],
        instructionTemplate:
          'Mid-band triage for {{event.payload.transactionId}}: {{event.payload.currency}} '
          + '{{event.payload.amount}} at score {{event.payload.score}} ({{event.payload.title}}). '
          + 'Score the account holistically — velocity {{event.payload.velocityHour}}/hr, device '
          + '{{event.payload.deviceTrust}} — and route to auto-clear, review, or hold.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.merchantCategory' },
        successCriteria: [
          'A triage verdict for {{event.payload.transactionId}} lands in exactly one queue.',
          'The verdict names the two strongest signals used.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 15, maxActiveAgents: 8, maxPending: 10 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-velocity-regime-mining',
      description:
        'Twenty-plus flagged movements in a day marks a regime change on the account, not a '
        + 'string of coincidences; the miner characterizes the regime for the fraud review board.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.transaction.flagged', tenantId: 'tenant-default' } },
      condition: 'max(event.payload.velocityHour, event.payload.velocityDay) >= 20',
      render: {
        templateSlug: 'insight-miner',
        overrides: [],
        instructionTemplate:
          'Account {{event.payload.accountId}} is in a velocity regime: {{event.payload.velocityHour}} '
          + 'flagged in the last hour, {{event.payload.velocityDay}} in the day (latest '
          + '{{event.payload.transactionId}}). Characterize the regime — burst, drip, or ring — and '
          + 'compare it against past confirmed-fraud regimes.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.merchantCategory' },
        successCriteria: [
          'The velocity regime on {{event.payload.accountId}} is classified with its signature.',
          'A comparison against confirmed-fraud regimes is included.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-freeze-sla-audit',
      description:
        'A freeze that missed its review SLA is itself a defect — customers are locked out '
        + 'beyond the promised window; the audit trail starts itself.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.account.frozen', tenantId: 'tenant-default' } },
      condition: 'event.payload.reviewedWithinSla == false',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Account {{event.payload.accountId}} was frozen (reason: {{event.payload.freezeReason}}) '
          + 'and has breached its review SLA. Assemble the {{event.payload.regulation}} audit trail: '
          + 'freeze timestamp, review attempts, and the customer-facing impact of the delay.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.regulation' },
        successCriteria: [
          'The SLA-breach trail for {{event.payload.accountId}} is complete with timestamps.',
          'The delay\'s customer impact is quantified.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-freeze-exposure-analyst',
      description:
        'Freezes holding large balances or joint holders carry restitution and relationship '
        + 'risk; the analyst sizes the exposure before anyone decides how long to hold.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.account.frozen', tenantId: 'tenant-default' } },
      condition: 'event.payload.balanceAtFreeze >= 50000 or event.payload.jointHolders >= 2',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Freeze on {{event.payload.accountId}} carries exposure: {{event.payload.balanceAtFreeze}} '
          + 'at freeze with {{event.payload.jointHolders}} joint holders. Size the exposure '
          + '(balances, pending settlements, joint-holder impact) and recommend review priority.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.freezeReason' },
        successCriteria: [
          'An exposure figure for {{event.payload.accountId}} is produced with its components.',
          'A review-priority recommendation is recorded.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-auto-freeze-precision-mining',
      description:
        'Automated velocity freezes need a precision score like any classifier; the miner '
        + 'reconciles this freeze against eventual outcomes to keep the automation honest.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.account.frozen', tenantId: 'tenant-default' } },
      condition: "event.payload.automated == true and event.payload.freezeReason == 'velocity'",
      render: {
        templateSlug: 'insight-miner',
        overrides: [{ path: 'model.temperature', value: 0.4 }],
        instructionTemplate:
          'The velocity auto-freeze fired on {{event.payload.accountId}} ({{event.payload.title}}). '
          + 'Reconcile this freeze against the account\'s eventual outcome and update the '
          + 'auto-freeze precision picture: what fraction of these freezes end justified?',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.freezeReason' },
        successCriteria: [
          'An outcome reconciliation for {{event.payload.accountId}} is recorded.',
          'The running precision estimate of the auto-freeze is updated.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 3, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-card-cross-border-trace',
      description:
        'A stolen-card report with cross-border activity in the last day usually means a ring, '
        + 'not a lone thief; the analyst traces the corridor while the trail is warm.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.card.stolen_reported', tenantId: 'tenant-default' } },
      condition: 'event.payload.crossBorderLast24h == true',
      render: {
        templateSlug: 'data-analyst',
        overrides: [{ path: 'model.temperature', value: 0.15 }],
        instructionTemplate:
          'Stolen-card report {{event.payload.cardId}} (account {{event.payload.accountId}}) shows '
          + 'cross-border activity in the last 24h; last transaction {{event.payload.lastTxnId}} '
          + '{{event.payload.lastTxnMinutesAgo}} minutes ago. Trace the corridor: merchants, '
          + 'terminals and sibling cards on the same route.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.reportSource' },
        successCriteria: [
          'The cross-border corridor for card {{event.payload.cardId}} is mapped with timestamps.',
          'Sibling cards on the same corridor are flagged.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-card-counterfeit-case',
      description:
        'Suspected counterfeit means the card was cloned, so every terminal that touched it is '
        + 'compromised until proven otherwise; the auditor builds the network case.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.card.stolen_reported', tenantId: 'tenant-default' } },
      condition: 'event.payload.counterfeitSuspected == true',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Card {{event.payload.cardId}} is reported stolen with COUNTERFEIT suspected. Build the '
          + '{{event.payload.regulation}} case: skim window, terminal candidates from the card\'s '
          + 'recent reads, and the reissue obligation for the account.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.regulation' },
        successCriteria: [
          'A skim window and terminal candidate list exist for card {{event.payload.cardId}}.',
          'The reissue obligation is recorded with a deadline.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 12, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-card-police-liaison',
      description:
        'Reports originating from law enforcement have evidentiary chain requirements ordinary '
        + 'cases do not; the liaison packet has to be right the first time.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.card.stolen_reported', tenantId: 'tenant-default' } },
      condition: "event.payload.reportSource == 'police'",
      render: {
        templateSlug: 'auditor',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Stolen-card report {{event.payload.cardId}} arrived via police report. Prepare the '
          + 'law-enforcement liaison packet under {{event.payload.regulation}}: verified transaction '
          + 'records for the case, chain-of-custody notes, and the disclosure boundaries.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.regulation' },
        successCriteria: [
          'A liaison packet for card {{event.payload.cardId}} exists with verified records.',
          'Disclosure boundaries are stated explicitly.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'kyc-sanctions-immediate-case',
      description:
        'A sanctions screening hit blocks onboarding by law until cleared; the case file opens '
        + 'itself the moment the alert lands.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.kyc.alert', tenantId: 'tenant-default' } },
      condition: "event.payload.alertType == 'sanctions_hit'",
      render: {
        templateSlug: 'auditor',
        overrides: [{ path: 'model.temperature', value: 0.05 }],
        instructionTemplate:
          'Sanctions screening hit on account {{event.payload.accountId}} (risk '
          + '{{event.payload.riskScore}}, {{event.payload.title}}). Open the immediate-action case '
          + 'under {{event.payload.regulation}}: match details, list source, blocking obligation, '
          + 'and the escalation path to the compliance officer.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.regulation' },
        successCriteria: [
          'The sanctions case for {{event.payload.accountId}} exists with list-source details.',
          'The compliance-officer escalation is recorded with a deadline.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'kyc-pep-enhanced-review',
      description:
        'A politically-exposed-person hit in a high-risk jurisdiction triggers enhanced due '
        + 'diligence, not a checkbox; the auditor prepares it with the full source trail.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.kyc.alert', tenantId: 'tenant-default' } },
      condition: "event.payload.alertType == 'pep_hit' and event.payload.countryRisk == 'high'",
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'PEP hit on account {{event.payload.accountId}} in a high-risk jurisdiction (risk '
          + '{{event.payload.riskScore}}). Prepare the enhanced due-diligence file per '
          + '{{event.payload.regulation}}: role verification, source-of-wealth narrative, and the '
          + 'approval chain required to proceed.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.regulation' },
        successCriteria: [
          'The EDD file for {{event.payload.accountId}} includes role verification.',
          'The required approval chain is named and started.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'kyc-doc-mismatch-analyst',
      description:
        'Document mismatches with low extraction confidence are usually scan artifacts, but '
        + 'somebody has to prove it; the analyst separates bad scans from bad actors.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.kyc.alert', tenantId: 'tenant-default' } },
      condition: "event.payload.alertType == 'doc_mismatch' and event.payload.docConfidence <= 0.6",
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'KYC document mismatch on {{event.payload.accountId}} at extraction confidence '
          + '{{event.payload.docConfidence}}. Determine scan-artifact versus deliberate alteration: '
          + 'compare extraction fields, check tampering signals, and recommend re-upload or escalation.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.alertType' },
        successCriteria: [
          'An artifact-or-alteration verdict for {{event.payload.accountId}} is recorded.',
          'The verdict names the specific fields examined.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-overnight-recap',
      description:
        'Every morning at 06:00, an overnight-flag count above ten gets a written recap so the '
        + 'day team starts with the night\'s shape, not a raw queue.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '0 6 * * *', timezone: 'UTC' } },
      condition: 'metrics.fraud_overnight_flagged > 10',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'Overnight fraud recap: {{metrics.fraud_overnight_flagged}} transactions were flagged '
          + 'since midnight. Produce the morning brief — flag mix by category, accounts with repeat '
          + 'flags, and anything that should jump the review queue.',
        contextPaths: { mission: 'rule.description', dataset: 'metrics.fraud_overnight_flagged' },
        successCriteria: [
          'The morning brief covers the flag mix by category.',
          'Repeat-flag accounts are named explicitly.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
    {
      name: 'fraud-chargeback-ratio-threshold',
      description:
        'A chargeback ratio sustained above 0.9% approaches the card-network program line; the '
        + 'threshold rule watches the ratio directly and audits the drivers when it holds.',
      enabled: true,
      kind: 'threshold',
      match: {
        kind: 'threshold',
        threshold: { metric: 'fraud.chargeback_ratio', comparator: '>', threshold: 0.9, sustainedMs: 300_000, resetThreshold: 0.5 },
      },
      condition: 'true',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'The rolling chargeback ratio has held above 0.9% (now {{metrics.fraud_chargeback_ratio}}). '
          + 'Audit the drivers: which merchants, reason codes and dispute outcomes are pushing the '
          + 'ratio toward the network program threshold.',
        contextPaths: { mission: 'rule.description', compliance_standard: 'rule.name' },
        successCriteria: [
          'The driver breakdown names the top merchants and reason codes.',
          'A corrective plan with owners is proposed.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 900_000, maxFiresPerMinute: 4, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'high-value-geo-mismatch',
      description: 'A 12.5k USD electronics purchase from Vietnam on a German account.',
      name: 'custom.transaction.flagged',
      priority: 'urgent',
      payload: {
        transactionId: 'TX-91001',
        accountId: 'ACC-4402',
        amount: 12500,
        currency: 'USD',
        merchantCategory: 'electronics',
        merchantCountry: 'VN',
        homeCountry: 'DE',
        velocityHour: 2,
        velocityDay: 9,
        nightWindow: false,
        deviceTrust: 'new',
        watchlistHit: false,
        score: 62,
        regulation: 'aml-cft',
        title: 'High-value electronics txn flagged',
      },
      mustMatch: ['fraud-high-value-audit', 'fraud-geo-mismatch-analyst'],
      mustNotMatch: [
        'fraud-night-velocity-audit',
        'fraud-crypto-ramp-mining',
        'fraud-rooted-device-forensics',
        'fraud-watchlist-case-builder',
        'fraud-mid-band-triage',
        'fraud-velocity-regime-mining',
      ],
    },
    {
      exampleId: 'night-gambling-burst',
      description: 'A night-window gambling burst: eight flagged transactions in an hour.',
      name: 'custom.transaction.flagged',
      priority: 'urgent',
      payload: {
        transactionId: 'TX-91002',
        accountId: 'ACC-4403',
        amount: 240,
        currency: 'EUR',
        merchantCategory: 'gambling',
        merchantCountry: 'PT',
        homeCountry: 'PT',
        velocityHour: 8,
        velocityDay: 22,
        nightWindow: true,
        deviceTrust: 'trusted',
        watchlistHit: false,
        score: 55,
        regulation: 'aml-cft',
        title: 'Night gambling velocity burst',
      },
      mustMatch: ['fraud-night-velocity-audit', 'fraud-velocity-regime-mining'],
      mustNotMatch: [
        'fraud-high-value-audit',
        'fraud-geo-mismatch-analyst',
        'fraud-crypto-ramp-mining',
        'fraud-rooted-device-forensics',
        'fraud-watchlist-case-builder',
        'fraud-mid-band-triage',
      ],
    },
    {
      exampleId: 'crypto-ramp-watchlist',
      description: 'A high-score crypto on-ramp purchase that also carries a watchlist hit.',
      name: 'custom.transaction.flagged',
      priority: 'urgent',
      payload: {
        transactionId: 'TX-91003',
        accountId: 'ACC-4404',
        amount: 3800,
        currency: 'USD',
        merchantCategory: 'crypto',
        merchantCountry: 'US',
        homeCountry: 'US',
        velocityHour: 3,
        velocityDay: 11,
        nightWindow: false,
        deviceTrust: 'new',
        watchlistHit: true,
        score: 84,
        regulation: 'aml-cft',
        title: 'Crypto ramp with watchlist hit',
      },
      mustMatch: [
        'fraud-crypto-ramp-mining',
        'fraud-watchlist-case-builder',
        'fraud-mid-band-triage',
      ],
      mustNotMatch: [
        'fraud-high-value-audit',
        'fraud-geo-mismatch-analyst',
        'fraud-night-velocity-audit',
        'fraud-rooted-device-forensics',
        'fraud-velocity-regime-mining',
      ],
    },
    {
      exampleId: 'rooted-device-luxury',
      description: 'A mid-band luxury purchase from a rooted device with a modest score.',
      name: 'custom.transaction.flagged',
      payload: {
        transactionId: 'TX-91004',
        accountId: 'ACC-4405',
        amount: 4200,
        currency: 'EUR',
        merchantCategory: 'luxury',
        merchantCountry: 'IT',
        homeCountry: 'IT',
        velocityHour: 5,
        velocityDay: 8,
        nightWindow: false,
        deviceTrust: 'rooted',
        watchlistHit: false,
        score: 51,
        regulation: 'psd2',
        title: 'Luxury purchase from rooted device',
      },
      mustMatch: ['fraud-rooted-device-forensics', 'fraud-mid-band-triage'],
      mustNotMatch: [
        'fraud-high-value-audit',
        'fraud-geo-mismatch-analyst',
        'fraud-night-velocity-audit',
        'fraud-crypto-ramp-mining',
        'fraud-watchlist-case-builder',
        'fraud-velocity-regime-mining',
      ],
    },
    {
      exampleId: 'velocity-freeze-sla-miss',
      description: 'An automated velocity freeze on a large joint account that missed its review SLA.',
      name: 'custom.account.frozen',
      payload: {
        accountId: 'ACC-4402',
        freezeReason: 'velocity',
        balanceAtFreeze: 82500,
        jointHolders: 3,
        automated: true,
        reviewedWithinSla: false,
        regulation: 'psd2',
        title: 'Velocity freeze breached review SLA',
      },
      mustMatch: [
        'fraud-freeze-sla-audit',
        'fraud-freeze-exposure-analyst',
        'fraud-auto-freeze-precision-mining',
      ],
      mustNotMatch: [],
    },
    {
      exampleId: 'stolen-card-cross-border',
      description: 'A phone-reported stolen card with cross-border activity and counterfeit suspicion.',
      name: 'custom.card.stolen_reported',
      priority: 'urgent',
      payload: {
        cardId: 'CD-77',
        accountId: 'ACC-4406',
        reportSource: 'phone',
        lastTxnId: 'TX-90998',
        lastTxnMinutesAgo: 55,
        crossBorderLast24h: true,
        counterfeitSuspected: true,
        regulation: 'card-network',
        title: 'Stolen card report with counterfeit pattern',
      },
      mustMatch: ['fraud-card-cross-border-trace', 'fraud-card-counterfeit-case'],
      mustNotMatch: ['fraud-card-police-liaison'],
    },
    {
      exampleId: 'kyc-sanctions-hit',
      description: 'A sanctions screening hit on a new account application.',
      name: 'custom.kyc.alert',
      priority: 'urgent',
      payload: {
        accountId: 'ACC-4407',
        alertType: 'sanctions_hit',
        riskScore: 91,
        countryRisk: 'high',
        docConfidence: 0.88,
        regulation: 'kyc-aml',
        title: 'Sanctions screen hit on onboarding',
      },
      mustMatch: ['kyc-sanctions-immediate-case'],
      mustNotMatch: ['kyc-pep-enhanced-review', 'kyc-doc-mismatch-analyst'],
    },
    {
      exampleId: 'kyc-doc-mismatch-low-confidence',
      description: 'A document mismatch alert where extraction confidence is poor.',
      name: 'custom.kyc.alert',
      payload: {
        accountId: 'ACC-4408',
        alertType: 'doc_mismatch',
        riskScore: 44,
        countryRisk: 'medium',
        docConfidence: 0.41,
        regulation: 'kyc-aml',
        title: 'Document mismatch at low confidence',
      },
      mustMatch: ['kyc-doc-mismatch-analyst'],
      mustNotMatch: ['kyc-sanctions-immediate-case', 'kyc-pep-enhanced-review'],
    },
  ],
};
