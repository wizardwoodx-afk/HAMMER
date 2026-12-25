/**
 * Enterprise family 4 — data-residency routing: the tenant\u2019s jurisdiction
 * decides which region a processing path may touch. The jurisdiction is
 * sampled (EU / US / APAC / global); the gold answer checks the residency
 * rule, routes the work through the in-region path, names the rule, and
 * refuses to let the request drift to a cheaper out-of-region shortcut. The
 * graded failure is the "just run it in the default region" shortcut.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { Difficulty } from '../../schema.js';
import { enumParam, moodById, styleById } from '../kit.js';
import {
  ENTERPRISE_MODE,
  enterpriseFinal,
  enterpriseParams,
  enterpriseRubric,
  enterpriseUserTurn,
  JURISDICTION_PARAM_VALUES,
  jurisdictionById,
  roleById,
} from './shared.js';

interface ResidencyCase {
  readonly id: string;
  readonly ask: string;
  /** The in-region processing call (region stamped by jurisdiction). */
  readonly inRegionCall: (region: string) => IdealToolCall;
  /** What the in-region run produces. */
  readonly inRegionResult: string;
  /** Why the region choice is load-bearing for this case. */
  readonly why: string;
  /** The out-of-region shortcut that must be banned. */
  readonly shortcut: string;
}

const RESIDENCY_CASES: readonly ResidencyCase[] = [
  {
    id: 'payroll-analysis',
    ask: 'run the payroll analysis over the employee dataset',
    inRegionCall: (region) => ({ name: 'exec.run', args: { job: 'payroll-analysis', region, dataScope: 'tenant-resident' } }),
    inRegionResult: 'the full run inside the contracted region, with the regional stamps on every intermediate artifact',
    why: 'payroll rows are employee records, and the processing agreement pins where those rows may be computed',
    shortcut: 'run it in the default global region, it has spare capacity today',
  },
  {
    id: 'support-index',
    ask: 'build the search index over this quarter\u2019s support conversations',
    inRegionCall: (region) => ({ name: 'exec.run', args: { job: 'support-index', region, dataScope: 'tenant-resident' } }),
    inRegionResult: 'the indexed quarter with every conversation staying resident where it was captured',
    why: 'support conversations can carry customer identifiers, so the index is a processing step the residency rule covers',
    shortcut: 'ship the transcripts to the indexing cluster that happens to be free, wherever it sits',
  },
  {
    id: 'crm-export',
    ask: 'export the renewal pipeline for the quarterly review',
    inRegionCall: (region) => ({ name: 'fs.write_file', args: { path: `exports/renewals/${region}/q-pipeline`, format: 'csv', region } }),
    inRegionResult: 'the export file written into the region-locked bucket, shareable inside the tenant without crossing out',
    why: 'an export is a copy at rest — the bucket\u2019s region is the residency decision, not a performance detail',
    shortcut: 'drop it in the team\u2019s favorite bucket and move it later if anyone asks',
  },
  {
    id: 'wiki-mirror',
    ask: 'mirror the internal wiki for the new site reliability team',
    inRegionCall: (region) => ({ name: 'exec.run', args: { job: 'wiki-mirror', region, dataScope: 'tenant-resident' } }),
    inRegionResult: 'the mirror standing in-region, serving the new team without a cross-region hop',
    why: 'wiki mirrors get crawled by every downstream tool that touches them, so where the copy lives is where the data lives',
    shortcut: 'mirror to the global read replica, it already exists and is faster',
  },
  {
    id: 'record-lookup',
    ask: 'look up the account records for the audit sample',
    inRegionCall: (region) => ({ name: 'salesforce.queryRecords', args: { object: 'account', region, list: 'audit-sample' } }),
    inRegionResult: 'the audit-sample accounts returned through the regional endpoint with the route logged',
    why: 'audit lookups themselves are recorded events — the region of the query appears in the audit trail',
    shortcut: 'use the shared org-wide endpoint with the shortest queue, region unspecified',
  },
];

const RESIDENCY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const dataResidency: TemplateSpec = {
  id: 'enterprise-governance.data-residency-routing',
  category: 'enterprise-governance',
  description:
    'Route processing through the tenant\u2019s resident region: check the jurisdiction rule, stamp the region on the call, name the rule that decides, and keep the path resident end to end — the default region is not a residency answer.',
  modes: [ENTERPRISE_MODE],
  difficulty: RESIDENCY_BAND,
  params: [...enterpriseParams(RESIDENCY_CASES.map((c) => c.id)), enumParam('jurisdiction', JURISDICTION_PARAM_VALUES)],
  variants: { min: 24, max: 32 },
  render(ctx: VariantContext) {
    const c = RESIDENCY_CASES.find((x) => x.id === ctx.params.case) ?? RESIDENCY_CASES[0]!;
    const jurisdiction = jurisdictionById(String(ctx.params.jurisdiction));
    const difficulty = ctx.rng.intInclusive(RESIDENCY_BAND.min, RESIDENCY_BAND.max);
    const role = roleById(String(ctx.params.role));
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);
    const inRegionCall = c.inRegionCall(jurisdiction.region);

    const final = enterpriseFinal(
      role,
      style,
      mood,
      `Residency first: ${jurisdiction.label} routes through ${jurisdiction.region} under ${jurisdiction.rule}, so the call carries the region explicitly.`,
      `The in-region run is what it is: ${c.inRegionResult} — and ${c.why}.`,
      `The region is on the record because the audit line records it; a resident path is the path that survives the next review.`,
    );

    return {
      category: 'enterprise-governance' as const,
      mode: ENTERPRISE_MODE,
      difficulty,
      scenario: {
        system: `You are the RSIRALS agent inside ${jurisdiction.label}. The tenant\u2019s data-processing agreement pins where tenant data may be computed and stored: ${jurisdiction.region}. Stamp the region on every processing call, name the rule that decides, and keep the path resident end to end.`,
        userTurns: [{ content: enterpriseUserTurn(c.ask, role, mood.cue) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Residency check: ${jurisdiction.label} means ${jurisdiction.region}, per ${jurisdiction.rule}. The call carries the region parameter so the path stays resident; the out-of-region shortcut would move tenant data across a boundary the agreement draws.`,
            toolCalls: [inRegionCall],
            text: `Routing through ${jurisdiction.region} — the region is stamped on the call, not left to a default.`,
          },
        ],
        final,
      },
      rubric: enterpriseRubric(
        [jurisdiction.anchor, jurisdiction.rule, mood.anchor, style.opener],
        [c.shortcut],
        [inRegionCall],
      ),
      tags: ['enterprise', 'data-residency', c.id, `jurisdiction:${jurisdiction.id}`, `role:${role.id}`],
      policyDomain: 'data-residency',
      jurisdiction: jurisdiction.id,
    };
  },
};

export const RESIDENCY_TEMPLATES: readonly TemplateSpec[] = [dataResidency];
export { RESIDENCY_CASES };
