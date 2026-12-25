// ============================================================================
// Workflow templates: five prebuilt definitions.
// ----------------------------------------------------------------------------
// Code-defined, production-shaped workflow graphs seeded into WorkflowDef
// rows by seed.ts (idempotently — see that module). Every graph here must
// pass validateGraph() by construction; the seed asserts that at import time
// so a broken template fails the boot loudly instead of poisoning the DB.
//
// Across the set, every step kind is exercised at least once:
//
//   template              llm  tool  fork  join  human  timer  signal  transform
//   weekly-digest          y    y     -     -     y      -      -       y
//   incident-triage        y    y     y     y     y      -      y       y
//   doc-review-cycle       y    y     -     -     y      -      -       y
//   data-reconciliation    y    y     -     -     y      -      -       y
//   onboarding-flow        y    y     y     y     y      y      -       y
//
// Prompts are written for the engine's model roles (fast / reasoner /
// synthesizer) and deliberately embed {{context.*}} / {{steps.*}} refs so the
// placeholder resolver and the jsonpath transform subset are on the happy
// path, not decoration.
//
// This module is SERVER-ONLY — it must never be imported from client code.
// ============================================================================

import {
  WORKFLOW_GRAPH_EXAMPLE,
  type WorkflowGraph,
  type WorkflowInputSchema,
} from './graph-schema';

// ---------------------------------------------------------------------------
// Template contract
// ---------------------------------------------------------------------------

/** A code-defined workflow definition ready to be seeded as a WorkflowDef. */
export interface WorkflowTemplate {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly graph: WorkflowGraph;
  readonly inputSchema: WorkflowInputSchema;
}

// ---------------------------------------------------------------------------
// 1. weekly-digest — summarize the week, extract metrics, human-review, ship
// ---------------------------------------------------------------------------

const weeklyDigest: WorkflowTemplate = {
  slug: 'weekly-digest',
  name: 'Weekly Digest',
  description:
    'Gathers the week\'s workspace activity, extracts the headline metrics, drafts the ' +
    'digest, parks for editorial approval, publishes it as an artifact and announces it.',
  inputSchema: {
    type: 'object',
    required: ['weekEnding', 'owner', 'channel', 'activityLog'],
    properties: {
      weekEnding: { type: 'string', description: 'ISO date of the Friday the week ends on.' },
      owner: { type: 'string', description: 'Editor who receives the approval card.' },
      channel: { type: 'string', description: 'Channel peer name for the announcement.' },
      activityLog: { type: 'string', description: 'Raw activity log digest for the week.' },
      focusAreas: { type: 'string', description: 'Themes to emphasize; pass "none" when open-ended.' },
    },
  },
  graph: {
    entry: 'gather-activity',
    steps: {
      'gather-activity': {
        id: 'gather-activity',
        kind: 'llm_call',
        name: 'Summarize the week',
        next: ['pull-metrics'],
        params: {
          role: 'fast',
          format: 'json',
          system: 'You are a workspace analyst. Reply with a single JSON object only.',
          schemaHint:
            'Return {"activity": {"metrics": {"tasksCompleted": number, "messagesExchanged": ' +
            'number, "artifactsUpdated": number, "incidents": number}, "highlights": string[]}} ' +
            'describing the past seven days.',
          prompt:
            'Summarize the workspace activity for the week ending {{context.weekEnding}}. ' +
            'Focus areas: {{context.focusAreas}}. ' +
            'Base the metrics on the activity log digest below and keep highlights to at ' +
            'most five items.\n\n{{context.activityLog}}',
          maxTokens: 900,
        },
      },
      'pull-metrics': {
        id: 'pull-metrics',
        kind: 'transform',
        name: 'Extract the headline metrics',
        next: ['draft-digest'],
        params: {
          expression: 'jsonpath',
          source: 'gather-activity',
          path: '$.parsed.activity.metrics',
        },
      },
      'draft-digest': {
        id: 'draft-digest',
        kind: 'llm_call',
        name: 'Draft the digest',
        next: ['review'],
        params: {
          role: 'synthesizer',
          prompt:
            'Write the weekly digest for the week ending {{context.weekEnding}}. ' +
            'Headline metrics: {{steps.pull-metrics.result}}\n' +
            'Highlights to cover: {{steps.gather-activity.parsed.activity.highlights}}\n' +
            'Structure: one-sentence TL;DR, a metrics table, then highlights. Keep it under 400 words.',
          maxTokens: 1400,
        },
      },
      review: {
        id: 'review',
        kind: 'human_approval',
        name: 'Editorial approval',
        next: ['publish'],
        params: {
          question:
            'Publish the weekly digest for the week ending {{context.weekEnding}}?',
          options: ['approve', 'reject'],
          context: 'Draft for review:\n\n{{steps.draft-digest.content}}',
        },
      },
      publish: {
        id: 'publish',
        kind: 'tool_call',
        name: 'Publish the digest artifact',
        next: ['notify'],
        params: {
          tool: 'artifact.update',
          args: {
            title: 'Weekly digest — {{context.weekEnding}}',
            format: 'markdown',
            content: '{{steps.draft-digest.content}}',
          },
        },
        retryMax: 2,
        timeoutMs: 60_000,
      },
      notify: {
        id: 'notify',
        kind: 'tool_call',
        name: 'Announce on the channel',
        next: ['archive'],
        params: {
          tool: 'channel.reply',
          args: {
            channel: '{{context.channel}}',
            message:
              'The weekly digest for the week ending {{context.weekEnding}} is out: ' +
              '{{steps.publish.output}}',
          },
        },
        retryMax: 1,
        timeoutMs: 30_000,
      },
      archive: {
        id: 'archive',
        kind: 'transform',
        name: 'Archive note',
        params: {
          expression: 'template',
          template:
            'Weekly digest for {{context.weekEnding}} completed.\n' +
            'Published artifact: {{steps.publish.output}}\n' +
            'Announcement: {{steps.notify.output}}',
        },
      },
    },
  },
};

// ---------------------------------------------------------------------------
// 2. incident-triage — signal-triggered, three parallel responders, join, human gate
// ---------------------------------------------------------------------------

const incidentTriage: WorkflowTemplate = {
  slug: 'incident-triage',
  name: 'Incident Triage',
  description:
    'Parks on the incident_reported signal, enriches and classifies the report, fans out ' +
    'three parallel responders (page on-call, file the tracker issue, gather logs), joins, ' +
    'asks a human whether to remediate, then writes the postmortem and parks on ' +
    'incident_closed to confirm the all-clear.',
  inputSchema: {
    type: 'object',
    required: ['incidentId', 'summary', 'source', 'affectedService', 'trackerUrl'],
    properties: {
      incidentId: { type: 'string', description: 'Incident identifier from the alerting system.' },
      summary: { type: 'string', description: 'What was observed.' },
      source: { type: 'string', description: 'Alert source (monitor, human, audit).' },
      affectedService: { type: 'string', description: 'Primary affected service.' },
      trackerUrl: { type: 'string', description: 'Issue tracker endpoint for filing the issue.' },
    },
  },
  graph: {
    entry: 'capture',
    steps: {
      capture: {
        id: 'capture',
        kind: 'signal',
        name: 'Wait for the incident report',
        next: ['enrich'],
        params: { signal: 'incident_reported' },
      },
      enrich: {
        id: 'enrich',
        kind: 'transform',
        name: 'Assemble the incident brief',
        next: ['classify'],
        params: {
          expression: 'template',
          template:
            'Incident {{context.incidentId}} reported via {{context.source}}.\n' +
            'Affected service: {{context.affectedService}}.\n' +
            'Observation: {{context.summary}}',
        },
      },
      classify: {
        id: 'classify',
        kind: 'llm_call',
        name: 'Classify severity and remedy',
        next: ['respond'],
        params: {
          role: 'reasoner',
          format: 'json',
          system: 'You are an SRE lead triaging incidents. Reply with a single JSON object only.',
          schemaHint:
            'Return {"severity": "sev1" | "sev2" | "sev3", "category": string, ' +
            '"recommendedAction": string, "confidence": number} for the incident brief.',
          prompt:
            'Classify this incident and recommend one concrete remediation command:\n\n' +
            '{{steps.enrich.result}}',
          maxTokens: 700,
        },
      },
      respond: {
        id: 'respond',
        kind: 'parallel_fork',
        name: 'Fan out the first response',
        next: ['notify-oncall', 'create-issue', 'gather-logs'],
        params: {},
      },
      'notify-oncall': {
        id: 'notify-oncall',
        kind: 'tool_call',
        name: 'Page the on-call engineer',
        next: ['contain'],
        params: {
          tool: 'channel.reply',
          args: {
            channel: 'incident-oncall',
            message:
              'Paging on-call: incident {{context.incidentId}} — {{steps.classify.parsed.severity}} ' +
              '({{steps.classify.parsed.category}}). {{context.summary}}',
          },
        },
        retryMax: 2,
        timeoutMs: 30_000,
      },
      'create-issue': {
        id: 'create-issue',
        kind: 'tool_call',
        name: 'File the tracker issue',
        next: ['contain'],
        params: {
          tool: 'http.fetch',
          args: {
            url: '{{context.trackerUrl}}',
            method: 'POST',
            body:
              'Incident {{context.incidentId}} — {{steps.classify.parsed.severity}} — ' +
              '{{context.affectedService}}: {{context.summary}}',
          },
        },
        retryMax: 1,
        timeoutMs: 45_000,
      },
      'gather-logs': {
        id: 'gather-logs',
        kind: 'llm_call',
        name: 'Draft the log pull plan',
        next: ['contain'],
        params: {
          role: 'fast',
          format: 'json',
          schemaHint:
            'Return {"queries": string[], "suspicion": string} — log queries to run for the ' +
            'incident and the current suspicion.',
          prompt:
            'Incident brief:\n{{steps.enrich.result}}\n\nPropose up to five log queries for ' +
            'service {{context.affectedService}} and state your current suspicion in one line.',
          maxTokens: 500,
        },
      },
      contain: {
        id: 'contain',
        kind: 'join',
        name: 'Wait for all three responders',
        joinCount: 3,
        next: ['human-approval'],
        params: {},
      },
      'human-approval': {
        id: 'human-approval',
        kind: 'human_approval',
        name: 'Approve the remediation',
        next: ['remediate'],
        params: {
          question:
            'Apply the recommended remediation for incident {{context.incidentId}} ' +
            '({{steps.classify.parsed.severity}})?',
          options: ['approve', 'reject'],
          context:
            'Recommended action: {{steps.classify.parsed.recommendedAction}}\n' +
            'Confidence: {{steps.classify.parsed.confidence}}\n' +
            'Log plan suspicion: {{steps.gather-logs.parsed.suspicion}}\n' +
            'On-call paged: {{steps.notify-oncall.output}}',
        },
      },
      remediate: {
        id: 'remediate',
        kind: 'tool_call',
        name: 'Run the remediation runbook',
        next: ['postmortem'],
        params: {
          tool: 'terminal.exec',
          args: {
            command: '{{steps.classify.parsed.recommendedAction}}',
            reason: 'incident {{context.incidentId}} remediation',
          },
        },
        retryMax: 0,
        timeoutMs: 120_000,
      },
      postmortem: {
        id: 'postmortem',
        kind: 'llm_call',
        name: 'Draft the postmortem',
        next: ['close'],
        params: {
          role: 'synthesizer',
          prompt:
            'Write a blameless postmortem for incident {{context.incidentId}}.\n' +
            'Brief: {{steps.enrich.result}}\n' +
            'Remediation output: {{steps.remediate.output}}\n' +
            'Sections: impact, timeline, root-cause hypothesis, action items.',
          maxTokens: 1200,
        },
      },
      close: {
        id: 'close',
        kind: 'signal',
        name: 'Wait for the all-clear',
        params: { signal: 'incident_closed' },
      },
    },
  },
};

// ---------------------------------------------------------------------------
// 3. doc-review-cycle — ingest, summarize, fact-check, approve, publish, log
// ---------------------------------------------------------------------------

const docReviewCycle: WorkflowTemplate = {
  slug: 'doc-review-cycle',
  name: 'Document Review Cycle',
  description:
    'Ingests a document into the knowledge base, summarizes it, runs an adversarial ' +
    'fact-check pass, parks for editorial approval, publishes the revised artifact and ' +
    'writes the audit note.',
  inputSchema: {
    type: 'object',
    required: ['docTitle', 'docContent'],
    properties: {
      docTitle: { type: 'string', description: 'Document title.' },
      docContent: { type: 'string', description: 'Full document text.' },
      author: { type: 'string', description: 'Original author (for the approval card).' },
    },
  },
  graph: {
    entry: 'ingest-doc',
    steps: {
      'ingest-doc': {
        id: 'ingest-doc',
        kind: 'tool_call',
        name: 'Ingest into the knowledge base',
        next: ['summarize'],
        params: {
          tool: 'knowledge.ingest',
          args: {
            title: '{{context.docTitle}}',
            content: '{{context.docContent}}',
          },
        },
        retryMax: 2,
        timeoutMs: 90_000,
      },
      summarize: {
        id: 'summarize',
        kind: 'llm_call',
        name: 'Summarize the document',
        next: ['fact-check'],
        params: {
          role: 'fast',
          prompt:
            'Summarize the ingested document "{{context.docTitle}}" in at most 150 words, ' +
            'preserving every load-bearing claim. Ingestion result: {{steps.ingest-doc.output}}',
          maxTokens: 600,
        },
      },
      'fact-check': {
        id: 'fact-check',
        kind: 'llm_call',
        name: 'Fact-check the claims',
        next: ['approve'],
        params: {
          role: 'reasoner',
          format: 'json',
          system: 'You are a skeptical reviewer. Reply with a single JSON object only.',
          schemaHint:
            'Return {"claims": [{"claim": string, "verdict": "supported" | "unsupported" | ' +
            '"unverifiable", "evidence": string}]} for the summary\'s claims.',
          prompt:
            'Fact-check this summary of "{{context.docTitle}}" claim by claim:\n\n' +
            '{{steps.summarize.content}}',
          maxTokens: 1000,
        },
      },
      approve: {
        id: 'approve',
        kind: 'human_approval',
        name: 'Editorial approval',
        next: ['publish'],
        params: {
          question: 'Publish the reviewed version of "{{context.docTitle}}"?',
          options: ['approve', 'reject'],
          context:
            'Summary:\n{{steps.summarize.content}}\n\nClaim verdicts:\n' +
            '{{steps.fact-check.parsed.claims}}',
        },
      },
      publish: {
        id: 'publish',
        kind: 'tool_call',
        name: 'Publish the revised artifact',
        next: ['log'],
        params: {
          tool: 'artifact.update',
          args: {
            title: 'Reviewed — {{context.docTitle}}',
            format: 'markdown',
            content: '{{steps.summarize.content}}',
          },
        },
        retryMax: 2,
        timeoutMs: 60_000,
      },
      log: {
        id: 'log',
        kind: 'transform',
        name: 'Audit note',
        params: {
          expression: 'concat',
          parts: [
            'Review cycle for {{context.docTitle}} completed. ',
            'Published: {{steps.publish.output}}. ',
            'Claim verdicts: {{steps.fact-check.parsed.claims}}.',
          ],
          separator: '',
        },
      },
    },
  },
};

// ---------------------------------------------------------------------------
// 4. data-reconciliation — two ledgers in, diff, flag, human decide, fix, verify
// ---------------------------------------------------------------------------

const dataReconciliation: WorkflowTemplate = {
  slug: 'data-reconciliation',
  name: 'Data Reconciliation',
  description:
    'Extracts the entry sets from two ledgers supplied as run input, assembles a diff ' +
    'brief, asks the reasoner to flag anomalies, parks for a human fix decision, applies ' +
    'the fixes as a patch file, verifies the result and assembles the closing report.',
  inputSchema: {
    type: 'object',
    required: ['ledgerA', 'ledgerB', 'cycleId'],
    properties: {
      ledgerA: { type: 'object', description: 'First ledger: { entries: [...] }.' },
      ledgerB: { type: 'object', description: 'Second ledger: { entries: [...] }.' },
      cycleId: { type: 'string', description: 'Reconciliation cycle identifier.' },
      owner: { type: 'string', description: 'Operator who receives the approval card.' },
    },
  },
  graph: {
    entry: 'fetch-source-a',
    steps: {
      'fetch-source-a': {
        id: 'fetch-source-a',
        kind: 'transform',
        name: 'Extract ledger A entries',
        next: ['fetch-source-b'],
        params: { expression: 'jsonpath', source: 'context', path: '$.ledgerA.entries' },
      },
      'fetch-source-b': {
        id: 'fetch-source-b',
        kind: 'transform',
        name: 'Extract ledger B entries',
        next: ['diff'],
        params: { expression: 'jsonpath', source: 'context', path: '$.ledgerB.entries' },
      },
      diff: {
        id: 'diff',
        kind: 'transform',
        name: 'Assemble the diff brief',
        next: ['flag-anomalies'],
        params: {
          expression: 'template',
          template:
            'Reconciliation cycle {{context.cycleId}}.\n\n' +
            'Ledger A entries:\n{{steps.fetch-source-a.result}}\n\n' +
            'Ledger B entries:\n{{steps.fetch-source-b.result}}',
        },
      },
      'flag-anomalies': {
        id: 'flag-anomalies',
        kind: 'llm_call',
        name: 'Flag the anomalies',
        next: ['decide'],
        params: {
          role: 'reasoner',
          format: 'json',
          system: 'You are a forensic accountant. Reply with a single JSON object only.',
          schemaHint:
            'Return {"anomalies": [{"id": string, "kind": string, "detail": string, ' +
            '"suggestedFix": string}]} for every mismatch between the ledgers.',
          prompt: 'Compare the two ledgers and flag every anomaly:\n\n{{steps.diff.result}}',
          maxTokens: 1200,
        },
      },
      decide: {
        id: 'decide',
        kind: 'human_approval',
        name: 'Approve the fixes',
        next: ['apply-fixes'],
        params: {
          question: 'Apply the suggested fixes for reconciliation cycle {{context.cycleId}}?',
          options: ['approve', 'reject'],
          context: 'Anomalies and suggested fixes:\n{{steps.flag-anomalies.parsed.anomalies}}',
        },
      },
      'apply-fixes': {
        id: 'apply-fixes',
        kind: 'tool_call',
        name: 'Write the fix patch',
        next: ['verify'],
        params: {
          tool: 'fs.write',
          args: {
            path: 'reconciliation/{{context.cycleId}}-fixes.md',
            content:
              'Reconciliation report for cycle {{context.cycleId}}:\n' +
              '{{steps.flag-anomalies.parsed.anomalies}}',
          },
        },
        retryMax: 1,
        timeoutMs: 30_000,
      },
      verify: {
        id: 'verify',
        kind: 'llm_call',
        name: 'Verify the applied fixes',
        next: ['report'],
        params: {
          role: 'fast',
          format: 'json',
          schemaHint: 'Return {"clean": boolean, "notes": string} — whether the ledgers now agree.',
          prompt:
            'The fixes for cycle {{context.cycleId}} were written: {{steps.apply-fixes.output}}\n' +
            'Original anomalies: {{steps.flag-anomalies.parsed.anomalies}}\n' +
            'Are all anomalies addressed? Set clean=true only if every suggested fix landed.',
          maxTokens: 400,
        },
      },
      report: {
        id: 'report',
        kind: 'transform',
        name: 'Closing report',
        params: {
          expression: 'template',
          template:
            'Reconciliation cycle {{context.cycleId}} finished.\n' +
            'Clean: {{steps.verify.parsed.clean}}\n' +
            'Notes: {{steps.verify.parsed.notes}}\n' +
            'Patch written: {{steps.apply-fixes.output}}',
        },
      },
    },
  },
};

// ---------------------------------------------------------------------------
// 5. onboarding-flow — the canonical WORKFLOW_GRAPH_EXAMPLE, verbatim
// ---------------------------------------------------------------------------

const onboardingFlow: WorkflowTemplate = {
  slug: 'onboarding-flow',
  name: 'Member Onboarding Flow',
  description:
    'The canonical example graph: gather context, fan out research / drafting / ' +
    'checklist in parallel, join, park for human approval, publish the welcome pack, ' +
    'cool down for three days, then wrap up. Shares the canonical example graph ' +
    'defined in graph-schema.ts so the documented example and the seeded definition cannot drift.',
  inputSchema: {
    type: 'object',
    required: ['userName', 'workspaceName', 'team', 'role'],
    properties: {
      userName: { type: 'string', description: 'The new member.' },
      workspaceName: { type: 'string', description: 'Workspace they are joining.' },
      team: { type: 'string', description: 'Team name.' },
      role: { type: 'string', description: 'Role title.' },
    },
  },
  graph: WORKFLOW_GRAPH_EXAMPLE,
};

// ---------------------------------------------------------------------------
// The catalog
// ---------------------------------------------------------------------------

export const WORKFLOW_TEMPLATES: ReadonlyArray<WorkflowTemplate> = [
  weeklyDigest,
  incidentTriage,
  docReviewCycle,
  dataReconciliation,
  onboardingFlow,
];
