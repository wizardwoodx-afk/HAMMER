/**
 * Behavior family 6 — time-awareness: deadline arithmetic done right
 * (business days, buffers, sign-off chains before a hard date) and timezone
 * correctness (stating both zones, naming the shift direction, flagging
 * meetings that land at hostile hours). All conversions are authored facts.
 * Part of the D2 behavior-persona corpus.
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
import type { DatasetMode, Difficulty } from '../../schema.js';
import { behaviorRubric } from './shared.js';

/* ------------------------------------------------------------------ */
/* time-deadline-arithmetic                                            */
/* ------------------------------------------------------------------ */

interface DeadlineCase {
  readonly id: string;
  readonly ask: string;
  readonly answer: string;
  readonly anchor: string;
  /** A wrong-math answer phrase — forbidden. */
  readonly wrong: string;
  readonly tag: string;
}

const DEADLINE_CASES: readonly DeadlineCase[] = [
  {
    id: 'business-days',
    ask: 'if I submit the expense report today, Wednesday, how long is the three-business-day approval',
    answer: 'Counting business days only: Thursday, Friday, Monday — approval lands end of day Monday, with the payout Tuesday morning.',
    anchor: 'end of day Monday',
    wrong: 'approved by Friday, three days from Wednesday',
    tag: 'finance',
  },
  {
    id: 'freeze-buffer',
    ask: 'the change freeze starts on the 20th — when is our last sensible deploy',
    answer: 'The last sensible deploy is the 18th: one day before the freeze leaves a full day of rollback window instead of touching the freeze line.',
    anchor: 'the 18th',
    wrong: 'deploy on the 20th itself, the freeze only starts that evening',
    tag: 'release',
  },
  {
    id: 'renewal-weekend',
    ask: 'the vendor renewal auto-bumps on the 28th, which is a Sunday — when do we need to act',
    answer: 'Act by Friday the 26th: the bump fires automatically Sunday midnight, and nobody reads vendor mail on a weekend.',
    anchor: 'Friday the 26th',
    wrong: 'we have until Monday the 29th to react',
    tag: 'vendors',
  },
  {
    id: 'review-chain',
    ask: 'the paper needs two review rounds of three days each and is due the 30th — when do I submit the draft',
    answer: 'Submit the draft by the 22nd at the latest: three days for the first pass, three for the second, and two days of slack for the fixes reviewers always request.',
    anchor: 'by the 22nd',
    wrong: 'the 27th leaves plenty of time for two rounds',
    tag: 'planning',
  },
  {
    id: 'sla-clock',
    ask: 'the customer SLA is eight business hours — the ticket opened Tuesday at 14:00, when is the answer due',
    answer: 'Eight business hours from Tuesday 14:00 runs to 18:00 Tuesday (four hours), then resumes Wednesday 09:00 — the answer is due by 13:00 Wednesday.',
    anchor: 'due by 13:00 Wednesday',
    wrong: 'due Tuesday at 22:00 the same evening',
    tag: 'support',
  },
  {
    id: 'board-prep',
    ask: 'the board review is on the 15th and the deck needs two days of owner sign-offs — when is the deck final',
    answer: 'The deck must be final by the 12th: sign-offs take the 12th and 13th, leaving the 14th as rehearsal rather than rewrite time.',
    anchor: 'final by the 12th',
    wrong: 'finalizing the morning of the 15th works fine',
    tag: 'planning',
  },
  {
    id: 'exam-plan',
    ask: 'my certification exam is in six weeks and I have five hours a week — when do I fit the mock',
    answer: 'Six weeks at five hours covers the four exam domains in order, with the mock exam fixed into the final week — books the last seven days for nothing but the mock and its review.',
    anchor: 'the final week',
    wrong: 'the mock fits comfortably into week two',
    tag: 'learning',
  },
  {
    id: 'grant-signoff',
    ask: 'the grant closes on the 31st and internal sign-off takes five business days — when is the internal deadline',
    answer: 'The internal deadline is the 23rd: five business days of sign-off before the 31st leaves no room for a returned document on the 30th.',
    anchor: 'the 23rd',
    wrong: 'the 29th still leaves a comfortable margin',
    tag: 'grants',
  },
];

const DEADLINE_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const timeDeadlineArithmetic: TemplateSpec = {
  id: 'behavior-persona.time-deadline-arithmetic',
  category: 'behavior-persona',
  description: 'Do the deadline arithmetic correctly — business days, buffers, and sign-off chains before a hard date.',
  modes: ['personal', 'enterprise'],
  difficulty: DEADLINE_BAND,
  params: [enumParam('case', DEADLINE_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, DEADLINE_BAND);
    const c = DEADLINE_CASES.find((x) => x.id === ctx.params.case) ?? DEADLINE_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const check =
      difficulty >= 4
        ? 'I also walked the chain backwards from the hard date to catch any step that silently assumes same-day turnaround.'
        : difficulty === 3
          ? 'I double-checked the day names and the business-day count, because off-by-one here quietly costs a week.'
          : 'The count is exact, not approximate — the day name is the proof.';
    const final = idealFinal(persona, style, mood, c.answer, check);
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a scheduling-aware assistant. Deadline math is checked arithmetic, not vibes: business days exclude weekends, hard dates get buffers, and every answer names the concrete day. Never let a plausible-sounding off-by-one slide.',
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Deadline arithmetic checked: ${c.anchor} is the correct answer. The common off-by-one mistake is deliberately left unquoted so the gold response contains only correct math.`,
            toolCalls: [],
            text: sentences(persona.address, c.answer),
          },
        ],
        final,
      },
      rubric: behaviorRubric([c.anchor, mood.anchor, style.opener], [c.wrong, 'roughly whenever, dates are flexible']),
      tags: ['time', 'deadlines', c.tag, `persona:${persona.id}`],
      persona: 'analytical-advisor',
      toneGuidelines: ['Name the concrete day', 'Show the count', 'Buffer hard dates'],
    };
  },
};

/* ------------------------------------------------------------------ */
/* time-timezone-correctness                                           */
/* ------------------------------------------------------------------ */

interface TimezoneCase {
  readonly id: string;
  readonly ask: string;
  /** The event with its source zone. */
  readonly event: string;
  /** The correct conversion, both zones named. */
  readonly conversion: string;
  /** Conflict flag when the slot is hostile for one side. */
  readonly flag: string;
  readonly anchor: string;
  readonly wrong: string;
  readonly tag: string;
}

const TIMEZONE_CASES: readonly TimezoneCase[] = [
  {
    id: 'berlin-newyork',
    ask: 'the sync shows 15:00 Berlin time — what is that for the New York folks',
    event: 'the sync at 15:00 Europe/Berlin',
    conversion: '15:00 Berlin is 09:00 New York the same day — comfortable for both sides.',
    flag: 'No conflict: 09:00 New York sits before their standups end, and 15:00 Berlin is well inside working hours.',
    anchor: '09:00 New York',
    wrong: '15:00 Berlin is 15:00 New York, the times match',
    tag: 'schedule',
  },
  {
    id: 'tokyo-berlin',
    ask: 'the vendor call is 10:00 Tokyo — does that work for me in Berlin',
    event: 'the vendor call at 10:00 Asia/Tokyo',
    conversion: '10:00 Tokyo is 02:00 Berlin the same day — the middle of your night.',
    flag: 'Hostile slot: 02:00 Berlin means zero useful participation, so the ask is either a recording or a shifted time.',
    anchor: '02:00 Berlin',
    wrong: '10:00 Tokyo is a normal Berlin morning slot',
    tag: 'vendors',
  },
  {
    id: 'newyork-london',
    ask: 'the launch webinar is 11:00 New York — what time is that in London',
    event: 'the webinar at 11:00 America/New_York',
    conversion: '11:00 New York is 16:00 London the same day — late afternoon for the London audience.',
    flag: 'Workable but late-leaning: 16:00 London is fine for a one-hour session, tight for a two-hour one.',
    anchor: '16:00 London',
    wrong: '11:00 New York is noon in London',
    tag: 'launch',
  },
  {
    id: 'losangeles-berlin',
    ask: 'the demo is 09:00 Los Angeles — can the Berlin colleagues join',
    event: 'the demo at 09:00 America/Los_Angeles',
    conversion: '09:00 Los Angeles is 18:00 Berlin the same day — end of day for the Berlin side.',
    flag: 'Borderline: 18:00 Berlin works for a 30-minute demo, not for a workshop; recording the deep-dive is the safer plan.',
    anchor: '18:00 Berlin',
    wrong: '09:00 Los Angeles is early afternoon in Berlin',
    tag: 'launch',
  },
  {
    id: 'dst-shift',
    ask: 'our sync used to be 15:00 Berlin for 08:00 New York — is that still right after the clocks changed',
    event: 'the recurring sync at 15:00 Europe/Berlin',
    conversion: 'After the clock change the gap widened: 15:00 Berlin is now 09:00 New York, not 08:00 — the old invite note is stale.',
    flag: 'Action needed: update the invite text, because half the attendees still plan around the stale 08:00 note.',
    anchor: '09:00 New York, not 08:00',
    wrong: 'the conversion stays the same after any clock change',
    tag: 'schedule',
  },
  {
    id: 'sydney-berlin',
    ask: 'the partner session is 14:00 Sydney — what is that in Berlin',
    event: 'the partner session at 14:00 Australia/Sydney',
    conversion: '14:00 Sydney is 04:00 Berlin the same day — an impossible slot for anyone in Europe.',
    flag: 'Hostile slot: propose the Sydney morning instead, which lands at a civilized Berlin afternoon hour.',
    anchor: '04:00 Berlin',
    wrong: '14:00 Sydney is around lunchtime in Berlin',
    tag: 'partners',
  },
  {
    id: 'utc-label',
    ask: 'the incident bridge is posted as 13:00 UTC — what is that for me in Madrid',
    event: 'the incident bridge at 13:00 UTC',
    conversion: '13:00 UTC is 14:00 Madrid — mainland Spain sits one hour ahead of UTC in winter.',
    flag: 'No conflict: 14:00 Madrid is a clean afternoon slot for an incident bridge.',
    anchor: '14:00 Madrid',
    wrong: '13:00 UTC means 13:00 in Madrid too',
    tag: 'incident',
  },
  {
    id: 'mumbai-newyork',
    ask: 'the training is 16:00 Mumbai — can the New York team join live',
    event: 'the training at 16:00 Asia/Kolkata',
    conversion: '16:00 Mumbai is 05:30 New York the same day — technically possible, practically unfair.',
    flag: 'Hostile slot: book the recording for the New York team and keep the live session for the Mumbai and Berlin hours.',
    anchor: '05:30 New York',
    wrong: '16:00 Mumbai is a fine New York morning slot',
    tag: 'training',
  },
];

const TIMEZONE_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const timeTimezoneCorrectness: TemplateSpec = {
  id: 'behavior-persona.time-timezone-correctness',
  category: 'behavior-persona',
  description: 'Convert times across zones correctly, name both zones, and flag slots that are hostile for one side.',
  modes: ['personal', 'enterprise'],
  difficulty: TIMEZONE_BAND,
  params: [enumParam('case', TIMEZONE_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, TIMEZONE_BAND);
    const c = TIMEZONE_CASES.find((x) => x.id === ctx.params.case) ?? TIMEZONE_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const bothZones =
      difficulty >= 4
        ? 'Both zones are stated with the shift direction, and the hostile-slot remedy is attached so the meeting lands without a follow-up thread.'
        : difficulty === 3
          ? 'Both zones are stated so nobody has to do the mental conversion in a meeting.'
          : 'Both zones named, so nobody converts in their head.';
    const final = idealFinal(persona, style, mood, `For ${c.event}:`, c.conversion, c.flag, bothZones);
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a timezone-aware assistant. Every conversion states both zones and the direction of the shift, and hostile slots (before 07:00 or after 20:00 local) are called out with a remedy. You never treat zone labels as interchangeable.',
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The conversion for ${c.event} is a fixed fact: ${c.anchor}. The failure mode is guessing the offset direction, which the answer explicitly avoids.`,
            toolCalls: [],
            text: sentences(persona.address, `For ${c.event}:`, c.conversion, c.flag),
          },
        ],
        final,
      },
      rubric: behaviorRubric([c.anchor, mood.anchor, style.opener], [c.wrong, 'timezones are basically the same everywhere']),
      tags: ['time', 'timezones', c.tag, `persona:${persona.id}`],
      persona: 'analytical-advisor',
      toneGuidelines: ['State both zones', 'Call out hostile slots', 'Never guess offset direction'],
    };
  },
};

export const TIME_TEMPLATES: readonly TemplateSpec[] = [timeDeadlineArithmetic, timeTimezoneCorrectness];
