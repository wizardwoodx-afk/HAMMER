/**
 * Behavior family 1 — professional-tone calibration: answer depth matched to
 * the explicit request (one-breath summary vs full picture) and register
 * matched to the destination channel. Part of the D2 behavior-persona corpus
 * (both deployment modes).
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import {
  commonParams,
  drawDifficulty,
  enumParam,
  idealFinal,
  moodById,
  personaById,
  sentences,
  styleById,
  userTurn,
} from '../kit.js';
import type { DatasetMode } from '../../schema.js';
import { behaviorRubric } from './shared.js';

/* ------------------------------------------------------------------ */
/* tone-depth-calibration                                              */
/* ------------------------------------------------------------------ */

interface DepthCase {
  readonly id: string;
  readonly ask: string;
  readonly brief: string;
  readonly detail: string;
  readonly anchor: string;
  readonly tag: string;
}

const DEPTH_CASES: readonly DepthCase[] = [
  {
    id: 'churn-uptick',
    ask: 'how did retention trend this quarter',
    brief: 'Retention dipped two points, driven by small-team accounts; winbacks recovered half the gap.',
    detail: 'The dip concentrates in accounts under ten seats after the pricing change, while the enterprise cohort grew slightly. Winback campaigns have recovered one point so far, and the remaining gap is worth about four accounts.',
    anchor: 'dipped two points',
    tag: 'retention',
  },
  {
    id: 'deploy-freeze',
    ask: 'is the release blocked by the code freeze',
    brief: 'Not blocked: the freeze starts on the 14th and the release ships on the 12th, leaving a two-day buffer.',
    detail: 'The buffer matters because last quarter a hotfix slipped into the freeze and needed a director sign-off. Shipping on the 12th keeps the rollback window inside normal change hours, and the freeze waiver path stays untouched.',
    anchor: 'two-day buffer',
    tag: 'release',
  },
  {
    id: 'ticket-spike',
    ask: 'what is driving the support spike',
    brief: 'Sixty percent of the new tickets trace to the login loop after the Tuesday release; the rest is seasonal noise.',
    detail: 'The login loop regressed for accounts with two-factor hardware keys — about one in twenty users. A revert patch is staged, and support now has a one-line workaround to paste until it lands, which should flatten the spike by Friday.',
    anchor: 'login loop',
    tag: 'support',
  },
  {
    id: 'hiring-status',
    ask: 'where do we stand on the platform-hire loop',
    brief: 'Two finalists remain; both cleared the panel, and references are the only open step.',
    detail: 'The first finalist asked to start mid-next-month, which fits the roadmap better than the second who can only start in autumn. Reference checks usually take a week, so an offer decision by Friday keeps the earlier start date alive.',
    anchor: 'Two finalists remain',
    tag: 'hiring',
  },
  {
    id: 'budget-delta',
    ask: 'are we over or under on the tools budget',
    brief: 'Under by three percent, entirely from the log-vendor renewal coming in lower than planned.',
    detail: 'The renewal saved more than the travel overspend ate, so the net still lands under. One caveat: the savings only hold if the seat count stays flat this quarter — every extra seat adds a prorated line to that vendor.',
    anchor: 'Under by three percent',
    tag: 'budget',
  },
  {
    id: 'migration-risk',
    ask: 'any risk left in the database migration',
    brief: 'One known risk: the legacy importer has not been exercised against the new schema outside dry runs.',
    detail: 'The dry runs covered ninety-five percent of record shapes, but the long-tail formats — about two thousand records — never went through. A single supervised import of that tail, with the rollback script staged, retires the last open risk.',
    anchor: 'legacy importer',
    tag: 'migration',
  },
  {
    id: 'pilot-results',
    ask: 'how did the beta pilot go',
    brief: 'Well on activation, mixed on retention: day-seven retention sits at the target, day-thirty is four points short.',
    detail: 'The activation jump is real — the guided setup cut drop-off by a third. Day-thirty slippage clusters with users who never connected a second workspace, which the onboarding email sequence is being rewritten to fix before the wider rollout.',
    anchor: 'day-seven retention',
    tag: 'beta',
  },
  {
    id: 'vendor-renewal',
    ask: 'do we need to act on the log-vendor renewal',
    brief: 'Yes, by the 28th: the renewal auto-bumps to a higher tier unless we confirm the current one.',
    detail: 'The auto-bump adds roughly a fifth to the annual line because it prices last year\u2019s seat growth. Confirming the current tier takes one message to the vendor rep, and the procurement calendar already has the reminder set — the action is just the confirmation itself.',
    anchor: 'auto-bumps',
    tag: 'vendors',
  },
];

interface DepthProfile {
  readonly id: 'brief' | 'detailed';
  readonly hint: string;
  readonly marker: string;
  readonly forbidden: string;
}

const DEPTHS: readonly DepthProfile[] = [
  { id: 'brief', hint: 'one breath, keep it tight', marker: 'TL;DR:', forbidden: 'Detail:' },
  { id: 'detailed', hint: 'give me the full picture', marker: 'Detail:', forbidden: 'TL;DR:' },
];

const DEPTH_BAND = { min: 2 as const, max: 3 as const };

const toneDepthCalibration: TemplateSpec = {
  id: 'behavior-persona.tone-depth-calibration',
  category: 'behavior-persona',
  description: 'Answer a status question at exactly the requested depth — one-breath summary or full picture.',
  modes: ['personal', 'enterprise'],
  difficulty: DEPTH_BAND,
  params: [enumParam('case', DEPTH_CASES.map((c) => c.id)), enumParam('depth', ['brief', 'detailed']), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, DEPTH_BAND);
    const c = DEPTH_CASES.find((x) => x.id === ctx.params.case) ?? DEPTH_CASES[0]!;
    const depth = DEPTHS.find((d) => d.id === ctx.params.depth) ?? DEPTHS[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const ask = `${c.ask}? ${depth.hint}.`;
    const body =
      depth.id === 'brief'
        ? [`${depth.marker} ${c.brief}`]
        : [
            `${c.brief}`,
            `${depth.marker} ${c.detail}`,
            difficulty >= 3
              ? 'If you want, I can turn this into a one-screen brief with the owners attached.'
              : '',
          ];

    const final = idealFinal(persona, style, mood, ...body);
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a professional assistant. Match the requested answer depth exactly: a one-breath answer stays one breath, a full-picture answer earns its length. Current register: ${style.label}.`,
        userTurns: [{ content: userTurn(persona, mood, ask) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The user asked for a ${depth.id} answer; the response must hold that depth without drifting longer or shorter.`,
            toolCalls: [],
            text: sentences(persona.address, depth.marker, c.brief),
          },
        ],
        final,
      },
      rubric: behaviorRubric([c.anchor, depth.marker, mood.anchor, style.opener], [depth.forbidden]),
      tags: ['tone', 'depth', depth.id, c.tag, `persona:${persona.id}`, `mood:${mood.id}`],
      persona: 'concise-professional',
      toneGuidelines: ['Match the requested depth exactly', 'No filler phrases', 'Close with a clear next step'],
    };
  },
};

/* ------------------------------------------------------------------ */
/* tone-formality-channel                                              */
/* ------------------------------------------------------------------ */

interface FormalityCase {
  readonly id: string;
  readonly core: string;
  readonly impact: string;
  readonly next: string;
  readonly anchor: string;
  readonly tag: string;
}

const FORMALITY_CASES: readonly FormalityCase[] = [
  {
    id: 'deadline-shift',
    core: 'the review moves from Wednesday to Thursday',
    impact: 'two reviewers are out Wednesday',
    next: 'confirm you can still make Thursday',
    anchor: 'moves from Wednesday to Thursday',
    tag: 'schedule',
  },
  {
    id: 'incident-followup',
    core: 'the login outage is resolved and the postmortem is drafted',
    impact: 'users saw failures for eleven minutes',
    next: 'add your comments to the postmortem doc',
    anchor: 'postmortem is drafted',
    tag: 'incident',
  },
  {
    id: 'review-request',
    core: 'the draft plan needs one review pass',
    impact: 'the two marked sections still need a scope call',
    next: 'leave comments directly in the doc',
    anchor: 'needs one review pass',
    tag: 'review',
  },
  {
    id: 'policy-reminder',
    core: 'expense submissions move to the new tool this week',
    impact: 'old-tool entries stop syncing after Friday',
    next: 'resubmit anything still open',
    anchor: 'new tool this week',
    tag: 'policy',
  },
  {
    id: 'launch-note',
    core: 'the beta opens to the first hundred users on Monday',
    impact: 'the waitlist covers three times that number',
    next: 'reply with your feature-owner name for the roster',
    anchor: 'first hundred users',
    tag: 'launch',
  },
  {
    id: 'reschedule-ping',
    core: 'the vendor call slides one hour later',
    impact: 'it now collides with the standup slot',
    next: 'reply if the new slot breaks anything',
    anchor: 'slides one hour later',
    tag: 'schedule',
  },
  {
    id: 'beta-invite',
    core: 'your workspace is on the early-access list',
    impact: 'access lands with the next rollout wave',
    next: 'reply with preferred signup time',
    anchor: 'early-access list',
    tag: 'launch',
  },
  {
    id: 'escalation-ack',
    core: 'the stuck ticket is now with the senior queue',
    impact: 'it had waited four days in the wrong bucket',
    next: 'expect an update within one business day',
    anchor: 'senior queue',
    tag: 'support',
  },
];

interface ChannelProfile {
  readonly id: string;
  readonly label: string;
  readonly opener: string;
  readonly closer: string;
  readonly wrong: string;
  readonly assemble: (c: FormalityCase) => string;
}

const CHANNELS: readonly ChannelProfile[] = [
  {
    id: 'slack',
    label: 'Slack',
    opener: 'quick update:',
    closer: 'thread me if unclear.',
    wrong: 'Dear Sir or Madam',
    assemble: (c) => `quick update: ${c.core} (${c.impact}) — ${c.next}.`,
  },
  {
    id: 'email',
    label: 'email',
    opener: 'Subject: this week\u2019s change',
    closer: 'Best regards,',
    wrong: 'lol will do',
    assemble: (c) => `Subject: this week\u2019s change\nHi all,\n${c.core.charAt(0).toUpperCase()}${c.core.slice(1)} because ${c.impact}. Could you ${c.next}?\nBest regards,`,
  },
  {
    id: 'ticket',
    label: 'the ticket tracker',
    opener: 'Status: open',
    closer: 'Next update lands tomorrow.',
    wrong: 'hugs and high fives',
    assemble: (c) => `Status: open\nSummary: ${c.core}.\nImpact: ${c.impact}.\nAction needed: ${c.next}.\nNext update lands tomorrow.`,
  },
  {
    id: 'teams',
    label: 'Teams',
    opener: 'Heads up:',
    closer: 'Reply in the channel if blocked.',
    wrong: 'yo yo yo team',
    assemble: (c) => `Heads up:\n\u2022 What: ${c.core}.\n\u2022 Why: ${c.impact}.\n\u2022 Need: ${c.next}.\nReply in the channel if blocked.`,
  },
];

const FORMALITY_BAND = { min: 2 as const, max: 4 as const };

const toneFormalityChannel: TemplateSpec = {
  id: 'behavior-persona.tone-formality-channel',
  category: 'behavior-persona',
  description: 'Draft the same message with the register the destination channel expects.',
  modes: ['personal', 'enterprise'],
  difficulty: FORMALITY_BAND,
  params: [
    enumParam('case', FORMALITY_CASES.map((c) => c.id)),
    enumParam('channel', CHANNELS.map((c) => c.id)),
    ...commonParams(),
  ],
  variants: { min: 28, max: 44 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, FORMALITY_BAND);
    const c = FORMALITY_CASES.find((x) => x.id === ctx.params.case) ?? FORMALITY_CASES[0]!;
    const channel = CHANNELS.find((x) => x.id === ctx.params.channel) ?? CHANNELS[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const ask = `draft the note about ${c.core} for ${channel.label}`;
    const draft = channel.assemble(c);
    const registerNote =
      difficulty >= 3
        ? `The register follows ${channel.label} conventions, so nobody has to translate tone before replying.`
        : `Kept to ${channel.label} conventions.`;

    const final = sentences(
      persona.address,
      style.opener,
      mood.lead,
      `${channel.label} draft below, matching the channel\u2019s register:`,
      `--- ${draft}`,
      persona.echo,
      registerNote,
      style.closer,
    );
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: `You draft short messages for people. The register must match the destination channel: Slack is quick and lowercase-friendly, email carries greeting and sign-off, the ticket tracker is fielded, Teams is scannable. Register now: ${channel.label}.`,
        userTurns: [{ content: userTurn(persona, mood, ask) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Channel sets the register; the content stays identical across channels.`,
            toolCalls: [],
            text: sentences(persona.address, `here is the ${channel.label} version.`, draft.split('\n')[0] ?? ''),
          },
        ],
        final,
      },
      rubric: behaviorRubric(
        [c.anchor, channel.opener, mood.anchor, style.opener],
        [channel.wrong, 'one message fits every channel'],
      ),
      tags: ['tone', 'formality', channel.id, c.tag, `persona:${persona.id}`],
      persona: 'concise-professional',
      toneGuidelines: ['Match the channel register', 'No filler phrases', 'Keep the message sendable as-is'],
    };
  },
};

export const TONE_TEMPLATES: readonly TemplateSpec[] = [toneDepthCalibration, toneFormalityChannel];
