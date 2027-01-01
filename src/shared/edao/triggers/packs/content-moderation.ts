/**
 * triggers/packs/content-moderation.ts — The Content Moderation pack.
 *
 * Trust-and-safety automation for a social platform: classifier-flagged
 * content, mass user reports and removal appeals. The pack pairs fast
 * removal lanes (critical toxicity, identity attacks, viral spread) with
 * due-process lanes (second opinions, appeal verification, crisis
 * resources) so speed never fully swallows fairness.
 *
 * Event family payload contracts (full schema on every record):
 *
 *   custom.content.flagged ::
 *     { contentId, contentType ('comment'|'post'|'video'|'livestream'),
 *       toxicityScore (0-100), categories: string[] ('hate'|'harassment'|
 *       'spam'|'self_harm'|'graphic'|'misinformation'), authorId,
 *       priorStrikes, sharesPerMinute, reportCount, policyVersion, title }
 *   custom.user.reported ::
 *     { reportId, targetUserId, reporterCount, reportReasons: string[],
 *       targetFollowerCount, accountAgeDays, priorActions, title }
 *   custom.appeal.filed ::
 *     { appealId, contentId, appellantId, ground ('mistake'|'context'|
 *       'new_evidence'|'policy_change'), hoursSinceRemoval, priorAppeals,
 *       expedited: boolean, title }
 *
 * Stance: 90+ toxicity, identity attacks and 500-share/minute spread get
 * P0 curators; borderline scores get a QA second opinion; self-harm
 * content gets a crisis-resource explainer aimed at the author; appeals
 * with priority grounds get verified, stale ones get an honest SLA
 * response. A sustained appeal-backlog threshold and an hourly queue
 * recap keep the human queue visible.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the content-moderation domain. */
export const contentModerationPack: TriggerPack = {
  packId: 'content-moderation',
  name: 'Content Moderation Pack',
  description:
    'Platform safety automation over flagged content, mass reports and appeals: curators run '
    + 'removal and labeling lanes, qa-verifiers give borderline scores a second opinion and '
    + 'verify appeal evidence, and explainers deliver crisis resources and honest SLA responses. '
    + 'Speed lanes for critical harm, due-process lanes for everything else.',
  domain: 'trust-and-safety',
  tags: ['moderation', 'toxicity', 'spam', 'appeals', 'brigading', 'self-harm', 'curation'],
  rules: [
    {
      name: 'mod-toxic-critical-removal',
      description:
        'A 90+ toxicity score is classifier-certified harm with no ambiguity worth debating; a '
        + 'curator removes and archives it before it spreads further.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.content.flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.toxicityScore >= 90',
      render: {
        templateSlug: 'curator',
        overrides: [{ path: 'model.temperature', value: 0.05 }],
        instructionTemplate:
          'Content {{event.payload.contentId}} ("{{event.payload.title}}", {{event.payload.contentType}}) '
          + 'scored {{event.payload.toxicityScore}} toxicity under policy {{event.payload.policyVersion}}. '
          + 'Remove it, archive the evidence, and record the strike against author {{event.payload.authorId}}.',
        contextPaths: { mission: 'event.payload.title', collection_scope: 'event.payload.contentId' },
        successCriteria: [
          'Content {{event.payload.contentId}} is removed with archived evidence.',
          'The strike is recorded against {{event.payload.authorId}} with the policy citation.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 30, maxActiveAgents: 10, maxPending: 10 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-identity-attack-escalation',
      description:
        'Hate and harassment categories at 70+ toxicity target people, not ideas; the curator '
        + 'escalates to removal plus an author-level review in one pass.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.content.flagged', tenantId: 'tenant-default' } },
      condition: "('hate' in event.payload.categories or 'harassment' in event.payload.categories) and event.payload.toxicityScore >= 70",
      render: {
        templateSlug: 'curator',
        overrides: [],
        instructionTemplate:
          'Content {{event.payload.contentId}} is an identity-attack signal: categories '
          + '{{event.payload.categories}} at toxicity {{event.payload.toxicityScore}}. Remove it and '
          + 'open an author-level review of {{event.payload.authorId}} — repeat identity attacks '
          + 'escalate to account action, not content action.',
        contextPaths: { mission: 'event.payload.title', collection_scope: 'event.payload.categories' },
        successCriteria: [
          'Content {{event.payload.contentId}} is removed under the identity-attack policy.',
          'An author-level review for {{event.payload.authorId}} is opened with the pattern history.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 20, maxActiveAgents: 8, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-spam-flood-purge',
      description:
        'Spam-flagged content with 25+ live reports is a campaign, not a post; the curator '
        + 'purges the campaign and quarantines the promotion links.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.content.flagged', tenantId: 'tenant-default' } },
      condition: "contains(event.payload.categories, 'spam') and event.payload.reportCount >= 25",
      render: {
        templateSlug: 'curator',
        overrides: [],
        instructionTemplate:
          'Spam campaign detected: {{event.payload.contentId}} ("{{event.payload.title}}") carries '
          + '{{event.payload.reportCount}} reports. Purge the campaign: the content, sibling posts '
          + 'from {{event.payload.authorId}}, and quarantine the promoted links.',
        contextPaths: { mission: 'event.payload.title', collection_scope: 'event.payload.contentId' },
        successCriteria: [
          'The campaign behind {{event.payload.contentId}} is purged including sibling posts.',
          'Promoted links are quarantined at the domain level.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 120_000, dedupWindowMs: 300_000, maxFiresPerMinute: 15, maxActiveAgents: 6, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-repeat-offender-case',
      description:
        'Three prior strikes plus another 60+ score means the author, not the post, is the '
        + 'problem; the curator assembles the account case with the full strike history.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.content.flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.priorStrikes >= 3 and event.payload.toxicityScore >= 60',
      render: {
        templateSlug: 'curator',
        overrides: [],
        instructionTemplate:
          'Author {{event.payload.authorId}} has {{event.payload.priorStrikes}} prior strikes and '
          + 'content {{event.payload.contentId}} just scored {{event.payload.toxicityScore}}. Assemble '
          + 'the repeat-offender case: strike history, escalation ladder position, and a recommended '
          + 'account action (suspension or shadow mute).',
        contextPaths: { mission: 'event.payload.title', collection_scope: 'event.payload.authorId' },
        successCriteria: [
          'A repeat-offender case for {{event.payload.authorId}} exists with the full strike list.',
          'A ladder-consistent account action is recommended.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-viral-distribution-pause',
      description:
        'Content spreading at 500 shares a minute outruns human review; pausing distribution '
        + 'buys the review time without prejudging the verdict.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.content.flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.sharesPerMinute >= 500',
      render: {
        templateSlug: 'curator',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Content {{event.payload.contentId}} is flagged while spreading at '
          + '{{event.payload.sharesPerMinute}} shares/minute. Pause its distribution now '
          + '({{event.payload.title}}), then run the review: harm verdict first, restore only on a '
          + 'clean verdict.',
        contextPaths: { mission: 'event.payload.title', collection_scope: 'event.payload.contentId' },
        successCriteria: [
          'Distribution of {{event.payload.contentId}} is paused and verified paused.',
          'A harm verdict is reached with the pause either lifted or made permanent.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 8, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-self-harm-crisis-response',
      description:
        'Self-harm flags are a person in trouble, not a policy violation; the responder\'s job '
        + 'is the crisis-resource explainer delivered fast, kindly, and without punishment.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.content.flagged', tenantId: 'tenant-default' } },
      condition: "contains(event.payload.categories, 'self_harm')",
      render: {
        templateSlug: 'explainer',
        overrides: [{ path: 'model.temperature', value: 0.2 }],
        instructionTemplate:
          'Content {{event.payload.contentId}} by {{event.payload.authorId}} carries a self_harm '
          + 'flag. Prepare the crisis response: remove the content from public feeds, and draft the '
          + 'warm handoff message with region-appropriate crisis resources — supportive language, '
          + 'no enforcement tone.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.authorId' },
        successCriteria: [
          'The crisis message for {{event.payload.authorId}} lists working, region-appropriate resources.',
          'The message tone is supportive with zero enforcement language.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-borderline-second-opinion',
      description:
        'Scores in the 55–70 band are where classifiers disagree with themselves; the QA pass '
        + 'keeps the false-positive rate honest before content gets labeled.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.content.flagged', tenantId: 'tenant-default' } },
      condition: 'event.payload.toxicityScore >= 55 and event.payload.toxicityScore < 70',
      render: {
        templateSlug: 'qa-verifier',
        overrides: [{ path: 'model.temperature', value: 0.15 }],
        instructionTemplate:
          'Borderline verdict needed: {{event.payload.contentId}} ("{{event.payload.title}}") sits at '
          + 'toxicity {{event.payload.toxicityScore}}. Verify against policy '
          + '{{event.payload.policyVersion}}: which category criteria actually match, and is the '
          + 'label justified or is this the false-positive band?',
        contextPaths: { mission: 'event.payload.title', acceptance_criteria: 'event.payload.policyVersion' },
        successCriteria: [
          'A label-justified verdict for {{event.payload.contentId}} cites the exact policy criteria.',
          'False-positive cases are routed to the classifier-feedback queue.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 12, maxActiveAgents: 8, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-graphic-sensitivity-label',
      description:
        'Graphic content below the removal bar still deserves a viewer warning; the curator '
        + 'labels and age-gates instead of deleting.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.content.flagged', tenantId: 'tenant-default' } },
      condition: "contains(event.payload.categories, 'graphic') and event.payload.toxicityScore < 70",
      render: {
        templateSlug: 'curator',
        overrides: [],
        instructionTemplate:
          'Content {{event.payload.contentId}} ({{event.payload.contentType}}, toxicity '
          + '{{event.payload.toxicityScore}}) is graphic but under the removal bar. Apply the '
          + 'sensitivity treatment: warning interstitial, age gate, and no recommendation feed '
          + 'placement.',
        contextPaths: { mission: 'event.payload.title', collection_scope: 'event.payload.contentId' },
        successCriteria: [
          'The sensitivity treatment is applied and verified on {{event.payload.contentId}}.',
          'The content is confirmed out of recommendation feeds.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-brigade-mass-report',
      description:
        'Fifty-plus reporters on one target is a brigade or a genuine scandal — either way the '
        + 'case needs a human-grade triage that single reports never get.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.user.reported', tenantId: 'tenant-default' } },
      condition: 'event.payload.reporterCount >= 50',
      render: {
        templateSlug: 'curator',
        overrides: [],
        instructionTemplate:
          'Report {{event.payload.reportId}} targets {{event.payload.targetUserId}} with '
          + '{{event.payload.reporterCount}} reporters. Triage as a possible brigade: cluster the '
          + 'reporters by account age and network, check target {{event.payload.targetUserId}}\'s '
          + 'content independently, and decide — violation, brigade, or both.',
        contextPaths: { mission: 'event.payload.title', collection_scope: 'event.payload.targetUserId' },
        successCriteria: [
          'A brigade-or-violation verdict for {{event.payload.reportId}} exists with reporter clusters.',
          'The target\'s content was independently reviewed, not just vote-counted.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-new-account-abuse-screen',
      description:
        'A week-old account already drawing ten reports is almost always a disposable abuse '
        + 'account; screen it before it graduates to something worse.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.user.reported', tenantId: 'tenant-default' } },
      condition: 'event.payload.accountAgeDays <= 7 and event.payload.reporterCount >= 10',
      render: {
        templateSlug: 'curator',
        overrides: [],
        instructionTemplate:
          'Report {{event.payload.reportId}}: {{event.payload.targetUserId}} is '
          + '{{event.payload.accountAgeDays}} days old with {{event.payload.reporterCount}} reports '
          + 'and {{event.payload.priorActions}} prior actions. Run the disposable-account screen: '
          + 'registration fingerprints, IP reuse, and content overlap with known banned accounts.',
        contextPaths: { mission: 'event.payload.title', collection_scope: 'event.payload.targetUserId' },
        successCriteria: [
          'The disposable-account screen for {{event.payload.targetUserId}} is complete.',
          'A ban-or-monitor decision is recorded with the evidence used.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-report-mix-explainer',
      description:
        'Three or more distinct report reasons on one target means reviewers will fight about '
        + 'jurisdiction; the explainer maps the mix before the fight starts.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.user.reported', tenantId: 'tenant-default' } },
      condition: 'len(event.payload.reportReasons) >= 3',
      render: {
        templateSlug: 'explainer',
        overrides: [{ path: 'model.temperature', value: 0.3 }],
        instructionTemplate:
          'Report {{event.payload.reportId}} against {{event.payload.targetUserId}} mixes '
          + '{{event.payload.reportReasons}} — multiple policy jurisdictions. Explain to the review '
          + 'queue which policy owns which reported behavior, and which single review would cover '
          + 'the most ground.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.targetUserId' },
        successCriteria: [
          'A policy-jurisdiction map for {{event.payload.reportId}} is posted to the queue.',
          'The recommended single review path is named.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 2, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-appeal-priority-review',
      description:
        'Expedited appeals and third-time appellants have earned a real re-review, not a form '
        + 'letter; the verifier re-reads the case against the original evidence.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.appeal.filed', tenantId: 'tenant-default' } },
      condition: 'event.payload.expedited == true or event.payload.priorAppeals >= 2',
      render: {
        templateSlug: 'qa-verifier',
        overrides: [],
        instructionTemplate:
          'Priority appeal {{event.payload.appealId}} on content {{event.payload.contentId}} '
          + '(appellant {{event.payload.appellantId}}, {{event.payload.priorAppeals}} prior appeals, '
          + 'ground: {{event.payload.ground}}). Re-verify the original removal against the policy '
          + 'version in force at removal time and recommend uphold, soften, or overturn.',
        contextPaths: { mission: 'event.payload.title', acceptance_criteria: 'event.payload.ground' },
        successCriteria: [
          'A re-verification of appeal {{event.payload.appealId}} cites the original policy text.',
          'The recommendation is one of uphold, soften, or overturn with reasons.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-appeal-sla-response',
      description:
        'Appeals sitting past 48 hours broke a promise the platform made; the responder drafts '
        + 'the honest SLA answer instead of letting the appellant stew.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.appeal.filed', tenantId: 'tenant-default' } },
      condition: 'event.payload.hoursSinceRemoval >= 48',
      render: {
        templateSlug: 'explainer',
        overrides: [{ path: 'model.temperature', value: 0.35 }],
        instructionTemplate:
          'Appeal {{event.payload.appealId}} from {{event.payload.appellantId}} is at '
          + '{{event.payload.hoursSinceRemoval}} hours since removal — past the appeal SLA. Draft the '
          + 'honest response: current queue position, why it slipped, and a firm answer date — plus '
          + 'the appeal-rights reminder.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.appellantId' },
        successCriteria: [
          'A response draft for {{event.payload.appealId}} states queue position and a firm date.',
          'The tone is honest about the delay without promising outcomes.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-appeal-evidence-verification',
      description:
        'New-evidence appeals can genuinely overturn a removal; the verifier checks the '
        + 'evidence before anyone commits to a decision either way.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.appeal.filed', tenantId: 'tenant-default' } },
      condition: "event.payload.ground == 'new_evidence'",
      render: {
        templateSlug: 'qa-verifier',
        overrides: [],
        instructionTemplate:
          'Appeal {{event.payload.appealId}} claims new evidence for content '
          + '{{event.payload.contentId}}. Verify the evidence: authenticity, whether it existed at '
          + 'removal time, and whether it changes the original verdict under the policy in force.',
        contextPaths: { mission: 'event.payload.title', acceptance_criteria: 'event.payload.ground' },
        successCriteria: [
          'An authenticity verdict for the evidence in {{event.payload.appealId}} is recorded.',
          'The evidence\'s effect on the original verdict is stated explicitly.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-appeal-backlog-threshold',
      description:
        'An appeal backlog held above 200 for five minutes means the review queue is drowning '
        + 'and SLAs are about to cascade; the threshold rule watches it directly.',
      enabled: true,
      kind: 'threshold',
      match: {
        kind: 'threshold',
        threshold: { metric: 'mod.appeal_backlog', comparator: '>', threshold: 200, sustainedMs: 300_000, resetThreshold: 100 },
      },
      condition: 'true',
      render: {
        templateSlug: 'qa-verifier',
        overrides: [],
        instructionTemplate:
          'The appeal backlog is {{metrics.mod_appeal_backlog}} and has held above 200 — the queue is '
          + 'drowning. Verify the queue state: which appeal classes are stuck, how deep the SLA '
          + 'breaches run, and what surge capacity would clear it.',
        contextPaths: { mission: 'rule.description', acceptance_criteria: 'rule.name' },
        successCriteria: [
          'The stuck appeal classes are named with their depths.',
          'A surge-capacity recommendation with an expected clear time is produced.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'mod-queue-recap-sweep',
      description:
        'Every hour the moderation queue gets a recap so the human team sees its own shape — '
        + 'age, mix and stuck items — instead of discovering it at shift end.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '30 * * * *', timezone: 'UTC' } },
      condition: 'metrics.mod_queue_depth > 0',
      render: {
        templateSlug: 'curator',
        overrides: [],
        instructionTemplate:
          'Hourly moderation queue recap: {{metrics.mod_queue_depth}} items. Summarize the queue '
          + 'shape — oldest items, category mix, and anything a human should pull next.',
        contextPaths: { mission: 'rule.description', collection_scope: 'metrics.mod_queue_depth' },
        successCriteria: [
          'The recap lists the queue age, mix and next-pull recommendation.',
          'Items older than one shift are explicitly flagged.',
        ],
        priority: 'P3',
      },
      firePolicy: { cooldownMs: 3_300_000, dedupWindowMs: 3_300_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'identity-attack-strikes',
      description: 'A 94-toxicity identity-attack comment from an author with four prior strikes.',
      name: 'custom.content.flagged',
      priority: 'urgent',
      payload: {
        contentId: 'CT-3301',
        contentType: 'comment',
        toxicityScore: 94,
        categories: ['hate', 'harassment'],
        authorId: 'usr-771',
        priorStrikes: 4,
        sharesPerMinute: 12,
        reportCount: 31,
        policyVersion: 'cp-2026.02',
        title: 'Identity-attack comment on news post',
      },
      mustMatch: [
        'mod-toxic-critical-removal',
        'mod-identity-attack-escalation',
        'mod-repeat-offender-case',
      ],
      mustNotMatch: [
        'mod-spam-flood-purge',
        'mod-viral-distribution-pause',
        'mod-self-harm-crisis-response',
        'mod-borderline-second-opinion',
        'mod-graphic-sensitivity-label',
      ],
    },
    {
      exampleId: 'viral-spam-giveaway',
      description: 'A spam wave spreading a fake giveaway at 720 shares per minute.',
      name: 'custom.content.flagged',
      priority: 'urgent',
      payload: {
        contentId: 'CT-3302',
        contentType: 'video',
        toxicityScore: 66,
        categories: ['spam'],
        authorId: 'usr-772',
        priorStrikes: 1,
        sharesPerMinute: 720,
        reportCount: 41,
        policyVersion: 'cp-2026.02',
        title: 'Spam wave pushing a fake giveaway',
      },
      mustMatch: [
        'mod-spam-flood-purge',
        'mod-viral-distribution-pause',
        'mod-borderline-second-opinion',
      ],
      mustNotMatch: [
        'mod-toxic-critical-removal',
        'mod-identity-attack-escalation',
        'mod-repeat-offender-case',
        'mod-self-harm-crisis-response',
        'mod-graphic-sensitivity-label',
      ],
    },
    {
      exampleId: 'self-harm-ideation',
      description: 'A self-harm ideation post with a borderline toxicity score.',
      name: 'custom.content.flagged',
      priority: 'urgent',
      payload: {
        contentId: 'CT-3303',
        contentType: 'post',
        toxicityScore: 61,
        categories: ['self_harm'],
        authorId: 'usr-773',
        priorStrikes: 0,
        sharesPerMinute: 3,
        reportCount: 2,
        policyVersion: 'cp-2026.02',
        title: 'Self-harm ideation post',
      },
      mustMatch: ['mod-self-harm-crisis-response', 'mod-borderline-second-opinion'],
      mustNotMatch: [
        'mod-toxic-critical-removal',
        'mod-identity-attack-escalation',
        'mod-spam-flood-purge',
        'mod-repeat-offender-case',
        'mod-viral-distribution-pause',
        'mod-graphic-sensitivity-label',
      ],
    },
    {
      exampleId: 'graphic-accident-footage',
      description: 'Graphic accident footage below the removal bar but needing a sensitivity label.',
      name: 'custom.content.flagged',
      payload: {
        contentId: 'CT-3304',
        contentType: 'video',
        toxicityScore: 64,
        categories: ['graphic'],
        authorId: 'usr-774',
        priorStrikes: 0,
        sharesPerMinute: 8,
        reportCount: 5,
        policyVersion: 'cp-2026.02',
        title: 'Graphic accident footage circulating',
      },
      mustMatch: ['mod-borderline-second-opinion', 'mod-graphic-sensitivity-label'],
      mustNotMatch: [
        'mod-toxic-critical-removal',
        'mod-identity-attack-escalation',
        'mod-spam-flood-purge',
        'mod-repeat-offender-case',
        'mod-viral-distribution-pause',
        'mod-self-harm-crisis-response',
      ],
    },
    {
      exampleId: 'brigade-against-creator',
      description: 'An 88-reporter brigade against an established creator with mixed reasons.',
      name: 'custom.user.reported',
      payload: {
        reportId: 'RP-2210',
        targetUserId: 'usr-900',
        reporterCount: 88,
        reportReasons: ['spam', 'impersonation', 'misinformation'],
        targetFollowerCount: 120000,
        accountAgeDays: 400,
        priorActions: 2,
        title: 'Brigade reporting against a creator',
      },
      mustMatch: ['mod-brigade-mass-report', 'mod-report-mix-explainer'],
      mustNotMatch: ['mod-new-account-abuse-screen'],
    },
    {
      exampleId: 'new-account-spam-wave',
      description: 'A three-day-old account already carrying fourteen reports.',
      name: 'custom.user.reported',
      payload: {
        reportId: 'RP-2211',
        targetUserId: 'usr-901',
        reporterCount: 14,
        reportReasons: ['spam'],
        targetFollowerCount: 30,
        accountAgeDays: 3,
        priorActions: 0,
        title: 'New account spam wave',
      },
      mustMatch: ['mod-new-account-abuse-screen'],
      mustNotMatch: ['mod-brigade-mass-report', 'mod-report-mix-explainer'],
    },
    {
      exampleId: 'third-appeal-new-evidence',
      description: 'A third appeal citing new evidence, filed within the SLA window.',
      name: 'custom.appeal.filed',
      payload: {
        appealId: 'AP-5501',
        contentId: 'CT-3301',
        appellantId: 'usr-771',
        ground: 'new_evidence',
        hoursSinceRemoval: 12,
        priorAppeals: 3,
        expedited: false,
        title: 'Third appeal with new context',
      },
      mustMatch: ['mod-appeal-priority-review', 'mod-appeal-evidence-verification'],
      mustNotMatch: ['mod-appeal-sla-response'],
    },
    {
      exampleId: 'stale-removal-appeal',
      description: 'A first appeal that has sat past the 48-hour SLA window.',
      name: 'custom.appeal.filed',
      payload: {
        appealId: 'AP-5502',
        contentId: 'CT-3310',
        appellantId: 'usr-780',
        ground: 'mistake',
        hoursSinceRemoval: 72,
        priorAppeals: 0,
        expedited: false,
        title: 'Stale removal appeal',
      },
      mustMatch: ['mod-appeal-sla-response'],
      mustNotMatch: ['mod-appeal-priority-review', 'mod-appeal-evidence-verification'],
    },
  ],
};
