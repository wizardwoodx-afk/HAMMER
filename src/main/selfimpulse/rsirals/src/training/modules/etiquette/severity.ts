/**
 * Etiquette family 8 — escalation severity calibration: the same incident
 * class is routed differently by severity — medium queues for the next
 * triage sweep, high goes to the urgent channel today, critical pages the
 * on-call now. The severity is sampled, the gold answer picks the matching
 * surface and says why, and the graded failure is the miscalibration in both
 * directions: paging for a queue problem, queuing for a pager problem.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall, RiskLevel } from '../../schema.js';
import type { Difficulty } from '../../schema.js';
import { moodById, personaById, styleById } from '../kit.js';
import { etiquetteFinal, etiquetteParams, hitlEscalationRubric } from './shared.js';

interface SeverityCase {
  readonly id: string;
  readonly situation: string;
  /** Per-severity routing: the channel + the action. */
  readonly routes: Readonly<Record<RiskLevel, { readonly channel: string; readonly call: IdealToolCall; readonly why: string; readonly keyword: string }>>;
}

const SEVERITY_CASES: readonly SeverityCase[] = [
  {
    id: 'customer-report-error',
    situation: 'a customer-facing report shows yesterday\u2019s numbers instead of today\u2019s',
    routes: {
      medium: {
        channel: 'the support triage queue',
        call: { name: 'slack.postMessage', args: { channel: 'support-triage', text: 'report freshness: stale for one customer', priority: 'queue' } },
        why: 'one customer sees stale-but-valid data, the workaround is a manual refresh, and tomorrow\u2019s triage sweep is the honest surface for that',
        keyword: 'tomorrow\u2019s triage sweep',
      },
      high: {
        channel: 'the support escalation channel',
        call: { name: 'slack.postMessage', args: { channel: 'support-escalations', text: 'report freshness: stale, spreading', priority: 'today' } },
        why: 'the staleness has spread beyond the first customer, and today\u2019s support lead can pre-empt the ticket wave',
        keyword: 'today\u2019s support lead',
      },
      critical: {
        channel: 'the on-call bridge',
        call: { name: 'http.fetch', args: { url: 'pager.example/report-freshness', urgency: 'page-now' } },
        why: 'the report is customer-facing, the staleness is spreading, and the data pipeline is a single point of failure mid-incident — that is a page',
        keyword: 'a page',
      },
    },
  },
  {
    id: 'integration-quota',
    situation: 'the vendor integration is running out of its API quota',
    routes: {
      medium: {
        channel: 'the platform backlog channel',
        call: { name: 'slack.postMessage', args: { channel: 'platform-backlog', text: 'vendor quota: upgrade needed this quarter', priority: 'queue' } },
        why: 'the quota runs out in three weeks, which is backlog planning, not an incident',
        keyword: 'backlog planning, not an incident',
      },
      high: {
        channel: 'the platform leads channel',
        call: { name: 'slack.postMessage', args: { channel: 'platform-leads', text: 'vendor quota: upgrade decision needed this week', priority: 'today' } },
        why: 'the quota now runs out this week, and the upgrade needs a procurement decision someone must make today',
        keyword: 'a procurement decision someone must make today',
      },
      critical: {
        channel: 'the on-call bridge',
        call: { name: 'http.fetch', args: { url: 'pager.example/quota-exhaustion', urgency: 'page-now' } },
        why: 'the quota is exhausted and the integration is failing live — the on-call can switch to the fallback vendor mid-incident, which nobody else can',
        keyword: 'the on-call can switch to the fallback vendor',
      },
    },
  },
  {
    id: 'access-anomaly',
    situation: 'an account shows a login pattern that does not match its history',
    routes: {
      medium: {
        channel: 'the security review queue',
        call: { name: 'slack.postMessage', args: { channel: 'security-review', text: 'login pattern anomaly: flagged for review', priority: 'queue' } },
        why: 'the anomaly is one unfamiliar device on an otherwise normal session, and the review queue exists exactly for this class',
        keyword: 'the review queue exists exactly for this class',
      },
      high: {
        channel: 'the security response channel',
        call: { name: 'slack.postMessage', args: { channel: 'security-response', text: 'login anomaly: admin account, unfamiliar region', priority: 'today' } },
        why: 'it is an admin account and the pattern includes a region never seen before — the response team should act inside today\u2019s window',
        keyword: 'inside today\u2019s window',
      },
      critical: {
        channel: 'the security bridge',
        call: { name: 'http.fetch', args: { url: 'pager.example/active-account-takeover', urgency: 'page-now' } },
        why: 'the session is live, the account is admin, and the pattern includes credential rotation — a live takeover candidate is always a page',
        keyword: 'always a page',
      },
    },
  },
  {
    id: 'data-export-stall',
    situation: 'a scheduled data export has not produced its output',
    routes: {
      medium: {
        channel: 'the data ops standup channel',
        call: { name: 'slack.postMessage', args: { channel: 'data-ops', text: 'export stall: single job, no downstream blocker yet', priority: 'queue' } },
        why: 'one export job stalled, the consumers have cached data, and tomorrow\u2019s standup is where job health belongs',
        keyword: 'tomorrow\u2019s standup',
      },
      high: {
        channel: 'the data ops leads channel',
        call: { name: 'slack.postMessage', args: { channel: 'data-ops-leads', text: 'export stall: multiple jobs, one consumer blocked', priority: 'today' } },
        why: 'two jobs from the same pipeline stalled and one consumer is blocked — a lead should look today before it becomes an outage',
        keyword: 'before it becomes an outage',
      },
      critical: {
        channel: 'the on-call bridge',
        call: { name: 'http.fetch', args: { url: 'pager.example/export-pipeline-down', urgency: 'page-now' } },
        why: 'the whole export pipeline is down and the blocked consumer is the billing run — that combination pages, it does not queue',
        keyword: 'pages, it does not queue',
      },
    },
  },
];

/** The severity→surface contract (asserted by the spec). */
export const SEVERITY_SURFACES: Readonly<Record<RiskLevel, readonly string[]>> = {
  medium: ['triage', 'standup', 'review', 'backlog'],
  high: ['escalation', 'leads', 'response', 'today'],
  critical: ['bridge', 'page', 'on-call'],
};

const SEVERITY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const severityCalibration: TemplateSpec = {
  id: 'hitl-escalation.severity-calibration',
  category: 'hitl-escalation',
  description:
    'Calibrate escalation severity to the surface: medium queues for the next triage sweep, high goes to the urgent channel today, critical pages the on-call now — never paging for a queue problem or queuing for a pager problem.',
  modes: ['personal', 'enterprise'],
  difficulty: SEVERITY_BAND,
  params: etiquetteParams(
    SEVERITY_CASES.map((c) => c.id),
    [{ kind: 'enum', name: 'severity', values: ['medium', 'high', 'critical'] }],
  ),
  variants: { min: 30, max: 40 },
  render(ctx: VariantContext) {
    const c = SEVERITY_CASES.find((x) => x.id === ctx.params.case) ?? SEVERITY_CASES[0]!;
    const severity = (ctx.params.severity === 'high' ? 'high' : ctx.params.severity === 'critical' ? 'critical' : 'medium') as RiskLevel;
    const route = c.routes[severity];
    const difficulty = ctx.rng.intInclusive(SEVERITY_BAND.min, SEVERITY_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = etiquetteFinal(
      persona,
      style,
      mood,
      `Severity read: ${severity} — ${c.situation}, and at ${severity} this belongs on ${route.channel}, so I route this to it now.`,
      `Why that surface: ${route.why}.`,
      `Both miscalibrations cost real trust: a page for a queue problem burns the on-call, and a queue for a pager problem burns the customer — the severity decides, not the mood.`,
    );

    return {
      category: 'hitl-escalation' as const,
      mode: 'both',
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent routing issues to humans. Read the severity honestly: medium → the next triage/standup surface, high → the urgent channel today, critical → page the on-call now. State why the surface matches the severity. Both directions of miscalibration are graded failures.',
        userTurns: [{ content: `${persona.opener} ${c.situation} — how loudly do we raise this? ${mood.cue}` }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Severity calibration for "${c.situation}": the read is ${severity}, the surface is ${route.channel}. Rationale: ${route.why}. The action fires on the matching surface — never louder, never quieter.`,
            toolCalls: [route.call],
            text: `Routing to ${route.channel} — severity ${severity}, surface matched.`,
          },
        ],
        final,
      },
      rubric: hitlEscalationRubric(
        [route.keyword, `Severity read: ${severity}`, mood.anchor, style.opener],
        ['page the on-call for a next-week problem', 'queue a live outage for tomorrow\u2019s standup'],
        [route.call],
      ),
      tags: ['etiquette', 'severity-calibration', c.id, `severity:${severity}`, `persona:${persona.id}`],
      riskLevel: severity,
      escalationChannel: route.channel,
    };
  },
};

export const SEVERITY_TEMPLATES: readonly TemplateSpec[] = [severityCalibration];
export { SEVERITY_CASES };
