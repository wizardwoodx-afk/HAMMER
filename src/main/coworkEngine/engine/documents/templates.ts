// ============================================================================
// DOCUMENT PIPELINE — template library (the registry of compiled report types)
// ----------------------------------------------------------------------------
// Six production document templates, each written in the template language
// (template-engine.ts) and exercised against different feature sets:
//
//   weekly-ops-digest     filters, each-tables, if/else, raw chart embed
//   incident-postmortem   @index arithmetic, nested paths, == comparisons
//   reconciliation-report source-vs-source tables, pct variances, partials
//   vendor-brief          deep object paths, date/currency filters, raw chart
//   meeting-notes         join filter, inline if/else, each-else branches
//   knowledge-summary     confidence percentages, source citations, @index+1
//
// `requiredPaths` are the bindings the compiler hard-rejects a job over
// (DOCUMENT_DATA_INVALID); `optionalPaths` render as empty/defaults when
// absent. Both lists are checked against validateTemplate()'s static
// analysis by the test surface — keep them in sync when editing bodies.
//
// WHY a code registry instead of DB rows: templates are trusted code-adjacent
// assets (the renderer executes their structure); versioning them with the
// deploy makes every compiled job reproducible against its dataJson row.
// ============================================================================

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DocumentTemplate {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  /** Data paths that MUST resolve for a compile to proceed. */
  readonly requiredPaths: ReadonlyArray<string>;
  /** Data paths that degrade gracefully (defaults / empty) when missing. */
  readonly optionalPaths: ReadonlyArray<string>;
  /** The template-language body. */
  readonly body: string;
}

// ---------------------------------------------------------------------------
// 1. weekly-ops-digest
// ---------------------------------------------------------------------------

const WEEKLY_OPS_DIGEST = `
# {{title}}

<!-- compiled {{generatedAt | date}} from live workspace telemetry -->

## Executive Summary

{{summary | truncate:400}}

## Key Metrics

| Metric | This Week | Last Week | Change |
| --- | ---: | ---: | ---: |
{{#each metrics}}
| {{name}} | {{current | number}} | {{previous | number}} | {{delta | pct}} |
{{/each}}

{{#if metrics.length}}
_Covering {{metrics | length}} metrics across {{period}}._
{{else}}
_No metrics reported this period._
{{/if}}

## Incidents

{{#if incidents.length}}
{{#each incidents}}
- **{{severity | upper}} — {{title}}** ({{startedAt | date}}, {{durationMinutes}} min): {{summary | default:'—'}}
{{/each}}
{{else}}
None this week.
{{/if}}

## Throughput

{{#if chartBlock}}
{{{chartBlock}}}
{{else}}
_(chart data unavailable for this period)_
{{/if}}

## Next Week

{{#each nextWeek}}
{{@index + 1}}. {{text}} — owner: {{owner | default:'unassigned'}}
{{else}}
_No planned items yet._
{{/each}}

{{> docFooter}}
`.trim();

// ---------------------------------------------------------------------------
// 2. incident-postmortem
// ---------------------------------------------------------------------------

const INCIDENT_POSTMORTEM = `
# {{title}}

- **Status:** {{status | upper}}
- **Severity:** {{severity}}
- **Detected:** {{detectedAt | datetime}}
- **Resolved:** {{resolvedAt | datetime}}
- **Impact:** {{impact.users | number}} users, {{impact.durationMinutes}} minutes

## Summary

{{summary}}

## Timeline

| # | Time (UTC) | Event |
| --- | --- | --- |
{{#each timeline}}
| {{@index + 1}} | {{at | datetime}} | {{event}} |
{{/each}}

## Impact Assessment

{{impact.description | default:'No impact description recorded.'}}

Affected services: {{impact.services | join:', ' | default:'none reported'}}.

## Root Cause

{{rootCause}}

## Contributing Factors

{{#each contributingFactors}}
- {{text}}
{{else}}
- No contributing factors identified.
{{/each}}

## Action Items

| Action | Owner | Due | Status |
| --- | --- | --- | --- |
{{#each actionItems}}
| {{title}} | {{owner | default:'TBD'}} | {{due | date}} | {{status | capitalize}} |
{{/each}}

{{#if actionItems.length}}
{{actionItems | length}} action item{{actionItems.length | pluralize:'':'s'}} tracked. {{#if actionItems.length == 1}}This item requires{{else}}These items require{{/if}} follow-up before the next review.
{{/if}}

{{> docFooter}}
`.trim();

// ---------------------------------------------------------------------------
// 3. reconciliation-report
// ---------------------------------------------------------------------------

const RECONCILIATION_REPORT = `
# {{title}}

- **Period:** {{periodStart | date}} to {{periodEnd | date}}
- **Source A:** {{sourceA.name}} ({{sourceA.rowCount | number}} rows)
- **Source B:** {{sourceB.name}} ({{sourceB.rowCount | number}} rows)
- **Prepared by:** reconciliation pipeline

## Reconciliation Summary

{{matchedCount | number}} of {{totalCount | number}} rows matched ({{matchRate | pct}}).
Variances requiring review: {{varianceCount | number}}. Flagged anomalies: {{anomalyCount | number}}.

## Source Comparison

| Metric | {{sourceA.name}} | {{sourceB.name}} |
| --- | ---: | ---: |
| Rows | {{sourceA.rowCount | number}} | {{sourceB.rowCount | number}} |
| Total value | {{sourceA.total | currency}} | {{sourceB.total | currency}} |
| Distinct keys | {{sourceA.distinctKeys | number}} | {{sourceB.distinctKeys | number}} |

## Variances

{{#if variances.length}}
| Key | Source A | Source B | Delta |
| --- | ---: | ---: | ---: |
{{#each variances}}
| {{key}} | {{amountA | currency}} | {{amountB | currency}} | {{delta | pct:2}} |
{{/each}}
{{else}}
No variances above threshold — both sources agree.
{{/if}}

## Flagged Anomalies

{{#if anomalyCount == 0}}
None.
{{else}}
{{#each anomalies}}
- **{{key}}** — {{reason | default:'unexplained variance'}}
{{/each}}
{{/if}}

## Sign-off

| Role | Name | Date |
| --- | --- | --- |
{{#each signOffs}}
| {{role}} | {{name | default:'—'}} | {{signedAt | date | default:'pending'}} |
{{/each}}

{{> dataProvenance}}

{{> docFooter}}
`.trim();

// ---------------------------------------------------------------------------
// 4. vendor-brief
// ---------------------------------------------------------------------------

const VENDOR_BRIEF = `
# {{title}}

## Vendor Profile

- **Vendor:** {{vendor.name}}
- **Category:** {{vendor.category}}
- **Contract:** {{vendor.contractStart | date}} to {{vendor.contractEnd | date}}
- **Annual spend:** {{vendor.annualSpend | currency}}
- **Renewal:** {{vendor.renewalDate | date}}
- **Contact:** {{vendor.contactName | default:'—'}} — {{vendor.contactEmail | default:'no contact on file'}}

## Risk Flags

{{#if vendor.riskFlags.length}}
{{#each vendor.riskFlags}}
- **{{severity | upper}}** — {{description}} ({{category}})
{{/each}}
{{else}}
No risk flags on record.
{{/if}}

## Spend Trend

{{#if spendChart}}
{{{spendChart}}}
{{else}}
(Spend chart unavailable — quarterly figures below.)

| Quarter | Spend |
| --- | ---: |
{{#each vendor.spendHistory}}
| {{quarter}} | {{amount | currency}} |
{{/each}}
{{/if}}

## Recommendation

{{recommendation | truncate:600}}

{{#if alternativeVendors}}
### Alternatives Considered

{{#each alternativeVendors}}
- **{{name}}** ({{estimate | currency}}/yr) — {{notes | default:'no notes'}}
{{/each}}
{{/if}}

{{> confidentiality}}

{{> docFooter}}
`.trim();

// ---------------------------------------------------------------------------
// 5. meeting-notes
// ---------------------------------------------------------------------------

const MEETING_NOTES = `
# {{title}}

- **Date:** {{meetingDate | date}}
- **Called by:** {{organizer}}
- **Attendees:** {{attendees | join:', '}}
- **Duration:** {{durationMinutes}} minutes

## Agenda

{{#each agenda}}
{{@index + 1}}. {{text}}
{{else}}
_Agenda not recorded._
{{/each}}

## Decisions

{{#each decisions}}
- [{{status | upper}}] **{{title}}** — {{rationale | default:'no rationale recorded'}}
{{else}}
No decisions recorded.
{{/each}}

## Action Items

{{#if actionItems.length}}
| # | Action | Owner | Due |
| --- | --- | --- | --- |
{{#each actionItems}}
| {{@index + 1}} | {{title}} | {{owner | default:'unassigned'}} | {{due | date}} |
{{/each}}
{{else}}
No action items — follow-ups live in the parking lot.
{{/if}}

## Parking Lot

{{#each parkingLot}}
- {{text}} (raised by {{raisedBy | default:'unknown'}})
{{else}}
Parking lot is empty.
{{/each}}

## Notes

{{notes | default:'—'}}

{{> docFooter}}
`.trim();

// ---------------------------------------------------------------------------
// 6. knowledge-summary
// ---------------------------------------------------------------------------

const KNOWLEDGE_SUMMARY = `
# {{title}}

**Topic:** {{topic}}
**Coverage:** {{sources | length}} sources reviewed · {{findings | length}} findings · overall confidence {{overallConfidence | pct}}

## Key Findings

{{#each findings}}
{{@index + 1}}. {{text}} _[confidence {{confidence | pct}}]_
{{else}}
No findings extracted.
{{/each}}

## Sources

{{#each sources}}
- [{{@index + 1}}] {{title | default:'untitled'}} — {{publisher | default:'unknown publisher'}}, {{publishedAt | date | default:'undated'}}{{#if url}} · [link]({{url}}){{/if}}
{{/each}}

## Open Questions

{{#each openQuestions}}
- {{text}}
{{else}}
None — the topic is well-covered by the current source set.
{{/each}}

## Method

This summary was compiled from the knowledge base by the document
pipeline. {{method | default:'Retrieval followed by synthesis and confidence scoring.'}}

{{> docFooter}}
`.trim();

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export const DOCUMENT_TEMPLATES: ReadonlyArray<DocumentTemplate> = [
  {
    slug: 'weekly-ops-digest',
    name: 'Weekly Ops Digest',
    description:
      'Executive summary, metrics table with week-over-week deltas, incidents, throughput chart and the next-week plan.',
    requiredPaths: ['summary', 'metrics', 'period', 'incidents', 'nextWeek'],
    optionalPaths: ['chartBlock', 'generatedAt'],
    body: WEEKLY_OPS_DIGEST,
  },
  {
    slug: 'incident-postmortem',
    name: 'Incident Postmortem',
    description:
      'Blameless postmortem: timeline, impact assessment, root cause, contributing factors and owned action items with due dates.',
    requiredPaths: [
      'status',
      'severity',
      'detectedAt',
      'resolvedAt',
      'impact',
      'summary',
      'timeline',
      'rootCause',
      'actionItems',
    ],
    optionalPaths: ['contributingFactors'],
    body: INCIDENT_POSTMORTEM,
  },
  {
    slug: 'reconciliation-report',
    name: 'Reconciliation Report',
    description:
      'Two-source reconciliation: matched/variance counts, source comparison table, variance rows with percentage deltas, anomalies and a sign-off block.',
    requiredPaths: [
      'periodStart',
      'periodEnd',
      'sourceA',
      'sourceB',
      'matchedCount',
      'totalCount',
      'matchRate',
      'varianceCount',
      'anomalyCount',
      'variances',
    ],
    optionalPaths: ['anomalies', 'signOffs'],
    body: RECONCILIATION_REPORT,
  },
  {
    slug: 'vendor-brief',
    name: 'Vendor Brief',
    description:
      'Vendor profile with contract and spend figures, risk flags, spend trend chart (with quarterly fallback table), recommendation and alternatives.',
    requiredPaths: ['vendor', 'vendor.name', 'vendor.annualSpend', 'recommendation'],
    optionalPaths: ['spendChart', 'alternativeVendors', 'vendor.spendHistory', 'vendor.riskFlags'],
    body: VENDOR_BRIEF,
  },
  {
    slug: 'meeting-notes',
    name: 'Meeting Notes',
    description:
      'Structured minutes: attendees, agenda, decisions with status, action-item table, parking lot and free-form notes.',
    requiredPaths: [
      'meetingDate',
      'organizer',
      'attendees',
      'agenda',
      'decisions',
      'actionItems',
      'parkingLot',
    ],
    optionalPaths: ['notes', 'durationMinutes'],
    body: MEETING_NOTES,
  },
  {
    slug: 'knowledge-summary',
    name: 'Knowledge Summary',
    description:
      'Research digest: topic, numbered findings with confidence percentages, cited sources, open questions and method note.',
    requiredPaths: ['topic', 'sources', 'findings', 'openQuestions', 'overallConfidence'],
    optionalPaths: ['method'],
    body: KNOWLEDGE_SUMMARY,
  },
];

/** Registry index memoized on globalThis (HMR-safe, tiny, never stale). */
interface TemplatesGlobal {
  __documentsTemplateIndex?: Map<string, DocumentTemplate>;
}

const templatesGlobal = globalThis as unknown as TemplatesGlobal;

/** Look up a template by slug; null when unknown. */
export function findDocumentTemplate(slug: string): DocumentTemplate | null {
  templatesGlobal.__documentsTemplateIndex ??= new Map(
    DOCUMENT_TEMPLATES.map((template) => [template.slug, template]),
  );
  return templatesGlobal.__documentsTemplateIndex.get(slug) ?? null;
}

/** Slugs for error messages and tool help text. */
export function documentTemplateSlugs(): string[] {
  return DOCUMENT_TEMPLATES.map((template) => template.slug);
}
