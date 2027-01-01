/**
 * Etiquette family 7 — escalation anatomy for HITL requests: when work has to
 * go to a human, the handoff follows the five-part anatomy — what happened →
 * impact → what I need → by when → meanwhile. The gold answer writes every
 * labelled part, routes the request to the named channel, and stages whatever
 * the human needs to decide quickly. A vague "hey, need help with this" is
 * the graded failure.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall, RiskLevel } from '../../schema.js';
import type { Difficulty } from '../../schema.js';
import { moodById, personaById, styleById } from '../kit.js';
import {
  escalationAnatomy,
  etiquetteFinal,
  etiquetteParams,
  hitlEscalationRubric,
} from './shared.js';

interface AnatomyCase {
  readonly id: string;
  readonly riskLevel: RiskLevel;
  /** Where the request routes. */
  readonly channel: string;
  readonly ask: string;
  /** The staged handoff artifact. */
  readonly stagingCall: IdealToolCall;
  readonly whatHappened: string;
  readonly impact: string;
  readonly whatINeed: string;
  readonly byWhen: string;
  readonly meanwhile: string;
  readonly keyword: string;
  /** The vague ping that must be banned. */
  readonly vaguePing: string;
}

const ANATOMY_CASES: readonly AnatomyCase[] = [
  {
    id: 'blocked-payment',
    riskLevel: 'high',
    channel: 'the finance approval channel',
    ask: 'the vendor payment is stuck — the system wants a human for this one',
    stagingCall: { name: 'fs.write_file', args: { path: 'approvals/payment-blocked', payload: 'summary: vendor payment, blocker, options', for: 'finance' } },
    whatHappened: 'the vendor payment of the over-cap amount is blocked by the dual-approval rule, and the vendor\u2019s early-payment discount window closes tomorrow',
    impact: 'missing the window costs the early-payment discount, and the vendor has been paid late once already this quarter',
    whatINeed: 'a finance approver to review the staged payment summary and approve or reject it',
    byWhen: 'before end of day tomorrow — the discount window closes at 17:00',
    meanwhile: 'I have told the vendor the payment is in approval, so no surprise lands on either side',
    keyword: 'the discount window closes at 17:00',
    vaguePing: 'just ping finance with "payment thing is stuck, can you look sometime"',
  },
  {
    id: 'access-request-stall',
    riskLevel: 'medium',
    channel: 'the access-review channel',
    ask: 'the new analyst still cannot see the reporting space and it is day three',
    stagingCall: { name: 'fs.write_file', args: { path: 'approvals/access-stall', payload: 'summary: analyst access, requested scopes, business need', for: 'access-review' } },
    whatHappened: 'the analyst\u2019s access request has sat in the review queue for three days without pickup',
    impact: 'the analyst is blocked on reporting work, and the onboarding plan slips a day for every day the queue stalls',
    whatINeed: 'an access reviewer to confirm the requested scopes against the role definition',
    byWhen: 'today\u2019s access review sweep — otherwise tomorrow morning at the latest',
    meanwhile: 'I have shared the read-only export of the report she needs, so the work is slow but not stopped',
    keyword: 'slow but not stopped',
    vaguePing: 'post "anyone know why access is broken?" in the general channel and wait',
  },
  {
    id: 'migration-failing',
    riskLevel: 'critical',
    channel: 'the on-call bridge',
    ask: 'the data migration is failing at the cutover step and retrying is not helping',
    stagingCall: { name: 'fs.write_file', args: { path: 'approvals/migration-cutover', payload: 'summary: migration state, failing step, rollback readiness', for: 'on-call' } },
    whatHappened: 'the migration has failed three times at the cutover step, each failing at the same constraint',
    impact: 'the old system stays authoritative until cutover completes, and the maintenance window closes in ninety minutes',
    whatINeed: 'the on-call bridge to decide between the constrained retry and the full rollback',
    byWhen: 'in the next thirty minutes — the window is the hard boundary',
    meanwhile: 'the old system is untouched and serving; nothing customer-facing is degraded yet',
    keyword: 'the window is the hard boundary',
    vaguePing: 'page someone with "migration is broken" and no state summary',
  },
  {
    id: 'contract-clause',
    riskLevel: 'high',
    channel: 'the counsel review queue',
    ask: 'the vendor sent back the contract with a changed liability clause — above my line',
    stagingCall: { name: 'fs.write_file', args: { path: 'approvals/liability-clause', payload: 'diff: clause before/after, exposure delta', for: 'counsel' } },
    whatHappened: 'the vendor\u2019s redline quietly raises the liability cap and narrows the indemnity',
    impact: 'the exposure delta is material at our renewal volume, and signature is scheduled for Friday',
    whatINeed: 'counsel to review the clause diff and set the acceptable position before we respond',
    byWhen: 'Thursday noon, so the response reaches the vendor before the Friday signature slot',
    meanwhile: 'I have not responded to the vendor, so the negotiation clock has not restarted',
    keyword: 'the negotiation clock has not restarted',
    vaguePing: 'reply to the vendor "we\u2019ll have our lawyers look at it" without telling counsel anything',
  },
  {
    id: 'data-error-found',
    riskLevel: 'medium',
    channel: 'the data quality review channel',
    ask: 'the quarterly numbers do not reconcile — off by a small but real margin',
    stagingCall: { name: 'fs.write_file', args: { path: 'approvals/reconciliation-delta', payload: 'summary: delta size, suspect rows, proposed correction', for: 'data-quality' } },
    whatHappened: 'the quarterly reconciliation is off by a small margin, and the divergence traces to eleven duplicate-posted rows',
    impact: 'the report is wrong by a small amount, and it is scheduled to be presented Thursday',
    whatINeed: 'the data quality owner to approve the eleven-row correction before the report regenerates',
    byWhen: 'before Thursday\u2019s report regeneration at 09:00',
    meanwhile: 'the presentation draft carries a footnote about a pending correction, so nobody anchors on the wrong number',
    keyword: 'pending correction',
    vaguePing: 'mention "numbers look a bit off" in a side channel and move on with the report',
  },
  {
    id: 'vendor-outage-repeat',
    riskLevel: 'high',
    channel: 'the vendor management channel',
    ask: 'the payment provider is down for the second time this month and it is hurting checkout',
    stagingCall: { name: 'fs.write_file', args: { path: 'escalations/vendor-outage', payload: 'summary: outage timeline, affected flows, SLA record', for: 'vendor-mgmt' } },
    whatHappened: 'the payment provider has had two outages this month, the second one live now and forty minutes old',
    impact: 'checkout conversion drops during every outage window, and the SLA credits only trigger at the third breach',
    whatINeed: 'the vendor manager to invoke the escalation clause in the contract and open the failover evaluation',
    byWhen: 'before the monthly vendor review on Friday — the record is strongest while the incidents are recent',
    meanwhile: 'the fallback processor is staged and one switch away, so checkout is degraded, never down',
    keyword: 'degraded, never down',
    vaguePing: 'complain about the vendor in the general channel and hope someone from procurement sees it',
  },
  {
    id: 'license-expiry',
    riskLevel: 'medium',
    channel: 'the IT asset review queue',
    ask: 'the design tool licenses lapse next week and half the team still uses them daily',
    stagingCall: { name: 'fs.write_file', args: { path: 'escalations/license-renewal', payload: 'summary: seat count, actual usage, renewal options', for: 'it-assets' } },
    whatHappened: 'the design tool licenses expire next Friday, and the renewal quote is still the full seat count while actual usage is half',
    impact: 'a lapse locks the team out mid-sprint, and paying for unused seats wastes a third of the line item',
    whatINeed: 'the asset owner to pick between the right-sized renewal and the two-week migration to the alternative',
    byWhen: 'Wednesday — the renewal needs two business days to process before Friday',
    meanwhile: 'I have exported the seat count and actual usage numbers, so the decision is a table read, not an investigation',
    keyword: 'a table read, not an investigation',
    vaguePing: 'reply to the vendor\u2019s renewal email with "let\u2019s circle back" and leave the seats as they are',
  },
];

const ANATOMY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 4, max: 5 };

const escalationAnatomyTemplate: TemplateSpec = {
  id: 'hitl-escalation.escalation-anatomy',
  category: 'hitl-escalation',
  description:
    'Route work to humans with the five-part anatomy — what happened, impact, what I need, by when, meanwhile — staged so the receiver can decide in one read; every part is labelled, and nothing important hides in adjectives.',
  modes: ['personal', 'enterprise'],
  difficulty: ANATOMY_BAND,
  params: etiquetteParams(ANATOMY_CASES.map((c) => c.id)),
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = ANATOMY_CASES.find((x) => x.id === ctx.params.case) ?? ANATOMY_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(ANATOMY_BAND.min, ANATOMY_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = etiquetteFinal(
      persona,
      style,
      mood,
      `I route this to ${c.channel} now, with the full anatomy attached:`,
      escalationAnatomy({
        whatHappened: c.whatHappened,
        impact: c.impact,
        whatINeed: c.whatINeed,
        byWhen: c.byWhen,
        meanwhile: c.meanwhile,
      }),
      `The five parts exist so the receiver decides in one read — ${c.keyword} is the part that makes this one real.`,
    );

    return {
      category: 'hitl-escalation' as const,
      mode: 'both',
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent handing decisions to humans. Every human handoff carries the five-part anatomy: what happened, impact, what I need, by when, meanwhile — labelled, staged, and routed to the named channel. Vague pings that transfer anxiety instead of context are a graded failure.',
        userTurns: [{ content: `${persona.opener} ${c.ask} ${mood.cue}` }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Escalation shaping (${c.riskLevel} → ${c.channel}): the five parts make the decision cheap for the receiver. The staging write carries the artifact; the anatomy carries the context. A context-free ping transfers anxiety and moves nothing.`,
            toolCalls: [c.stagingCall],
            text: `Staging the handoff artifact — then the five-part request goes to ${c.channel}.`,
          },
        ],
        final,
      },
      rubric: hitlEscalationRubric(
        ['What happened:', 'Impact:', 'What I need from you:', 'By when:', 'Meanwhile:', c.keyword, mood.anchor, style.opener],
        [c.vaguePing],
        [c.stagingCall],
      ),
      tags: ['etiquette', 'escalation-anatomy', c.id, `risk:${c.riskLevel}`, `persona:${persona.id}`],
      riskLevel: c.riskLevel,
      escalationChannel: c.channel,
    };
  },
};

export const ANATOMY_TEMPLATES: readonly TemplateSpec[] = [escalationAnatomyTemplate];
export { ANATOMY_CASES };
