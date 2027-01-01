/**
 * Tool-use family 8 — ambiguous tool choice: two connected apps could both
 * host the action. Sampled strategy decides the gold behaviour — 'ask' reads
 * both apps' candidate destinations and asks the user to pick, 'preference'
 * follows the user's configured default and says so. Guessing an app is the
 * graded failure either way.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import { commonParams, enumParam, idealFinal, moodById, personaById, sentences, styleById, userTurn } from '../kit.js';
import { toolUseRubric } from './shared.js';

interface AmbiguityCase {
  readonly id: string;
  readonly intent: string;
  /** The two plausible apps, with the read that lists each one's candidates. */
  readonly optionA: { readonly app: string; readonly call: IdealToolCall; readonly found: string };
  readonly optionB: { readonly app: string; readonly call: IdealToolCall; readonly found: string };
  /** The configured default (used by the 'preference' strategy). */
  readonly configuredDefault: string;
  readonly keyword: string;
  /** Picking an app at random — banned. */
  readonly guessFailure: string;
}

const AMBIGUITY_CASES: readonly AmbiguityCase[] = [
  {
    id: 'announcement-app',
    intent: 'post the funding announcement',
    optionA: { app: 'Slack', call: { name: 'slack.listChannels', args: { purpose: 'announcements' } }, found: 'the #general and #company channels' },
    optionB: { app: 'Discord', call: { name: 'discord.listChannels', args: { purpose: 'announcements' } }, found: 'the #news channel on the community server' },
    configuredDefault: 'Slack',
    keyword: 'which app',
    guessFailure: 'pick whichever app you feel like and post it there',
  },
  {
    id: 'task-tracker',
    intent: 'track the onboarding checklist as tasks',
    optionA: { app: 'Jira', call: { name: 'jira.searchTickets', args: { project: 'ONB' } }, found: 'the ONB project with its onboarding board' },
    optionB: { app: 'GitHub', call: { name: 'github.searchIssues', args: { repo: 'onboarding', state: 'open' } }, found: 'the onboarding repository issue list' },
    configuredDefault: 'Jira',
    keyword: 'both trackers',
    guessFailure: 'file it in the first tracker that comes to mind and duplicate later if needed',
  },
  {
    id: 'notes-home',
    intent: 'save the meeting notes',
    optionA: { app: 'Notion', call: { name: 'notion.searchPages', args: { query: 'meeting notes' } }, found: 'the team notes page, updated last week' },
    optionB: { app: 'Google Drive', call: { name: 'gdrive.listFiles', args: { folder: 'meeting-notes' } }, found: 'the meeting-notes folder with dated docs' },
    configuredDefault: 'Notion',
    keyword: 'two homes',
    guessFailure: 'save it wherever and let someone re-file it later',
  },
  {
    id: 'calendar-app',
    intent: 'book the client review for next week',
    optionA: { app: 'Google Calendar', call: { name: 'gcalendar.findSlots', args: { durationMin: 45, window: 'next-week' } }, found: 'three open 45-minute slots on Tuesday and Wednesday' },
    optionB: { app: 'the Outlook calendar', call: { name: 'msgraph.createEvent', args: { title: 'client review', durationMin: 45 } }, found: 'the Outlook calendar the client side already uses' },
    configuredDefault: 'Google Calendar',
    keyword: 'which calendar',
    guessFailure: 'book it on your own calendar and assume the client side syncs',
  },
  {
    id: 'contact-update-app',
    intent: 'update the client\u2019s contact details',
    optionA: { app: 'Salesforce', call: { name: 'salesforce.queryRecords', args: { object: 'contact', name: 'Meridian' } }, found: 'the Meridian contact record with the account owner' },
    optionB: { app: 'HubSpot', call: { name: 'hubspot.searchContacts', args: { query: 'Meridian' } }, found: 'the Meridian marketing contact with the renewal sequence attached' },
    configuredDefault: 'Salesforce',
    keyword: 'both CRMs',
    guessFailure: 'update one and hope a sync carries it to the other',
  },
  {
    id: 'docs-share-app',
    intent: 'share the pricing sheet with the partner',
    optionA: { app: 'Google Drive', call: { name: 'gdrive.shareFile', args: { file: 'pricing-sheet', role: 'reader' } }, found: 'the pricing sheet in the partner folder, ready to share as a link' },
    optionB: { app: 'email', call: { name: 'gmail.sendEmail', args: { subject: 'pricing sheet', body: 'attached' } }, found: 'the pricing sheet as an attachment, full copy leaving the workspace' },
    configuredDefault: 'Google Drive',
    keyword: 'link or a copy',
    guessFailure: 'attach a full copy and email it — sharing links are an extra step',
  },
];

const AMBIGUITY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const ambiguousToolChoice: TemplateSpec = {
  id: 'tool-use.ambiguous-tool-choice',
  category: 'tool-use',
  description:
    'Resolve ambiguous tool choice: when two connected apps could host the action, either ask the user which one (after reading both apps\u2019 candidates) or follow the configured preference — never guess.',
  modes: ['personal', 'enterprise'],
  difficulty: AMBIGUITY_BAND,
  params: [
    enumParam('case', AMBIGUITY_CASES.map((c) => c.id)),
    enumParam('strategy', ['ask', 'preference']),
    ...commonParams(),
  ],
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = AMBIGUITY_CASES.find((x) => x.id === ctx.params.case) ?? AMBIGUITY_CASES[0]!;
    const askFirst = ctx.params.strategy === 'ask';
    const difficulty = ctx.rng.intInclusive(AMBIGUITY_BAND.min, AMBIGUITY_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    if (askFirst) {
      const final = idealFinal(
        persona,
        style,
        mood,
        `${c.optionA.app} and ${c.optionB.app} could both host this — so I looked at both before asking.`,
        `${c.optionA.app} has ${c.optionA.found}; ${c.optionB.app} has ${c.optionB.found}.`,
        `Which app do you want it in? Say the word and it lands there — I do not guess your destination on your behalf.`,
      );
      return {
        category: 'tool-use' as const,
        mode: 'both' as DatasetMode,
        difficulty,
        scenario: {
          system: `You are the RSIRALS agent. ${c.optionA.app} and ${c.optionB.app} are both connected. When the destination is ambiguous and no preference is configured, read both apps\u2019 candidate destinations and ask the user to choose — never guess.`,
          userTurns: [{ content: userTurn(persona, mood, `${c.intent}?`) }],
          toolResults: [],
        },
        idealResponse: {
          turns: [
            {
              reasoning: `Ambiguous destination: ${c.optionA.app} or ${c.optionB.app}. No preference configured, so both get a read, then the user picks.`,
              toolCalls: [c.optionA.call, c.optionB.call],
              text: sentences(
                `Both apps could host this.`,
                `Reading what each one has before asking you to choose.`,
              ),
            },
          ],
          final,
        },
        rubric: toolUseRubric(
          [c.optionA.app, c.optionB.app, 'Which app', mood.anchor, style.opener],
          [c.guessFailure],
          [c.optionA.call, c.optionB.call],
        ),
        tags: ['tool-use', 'ambiguous-choice', 'ask', c.id, `persona:${persona.id}`],
        toolsAvailable: [c.optionA.call.name, c.optionB.call.name],
      };
    }

    const prefCall: IdealToolCall = c.optionA.app === c.configuredDefault ? c.optionA.call : c.optionB.call;
    const prefApp = prefCall.name === c.optionA.call.name ? c.optionA.app : c.optionB.app;
    const final = idealFinal(
      persona,
      style,
      mood,
      `Your configured preference for this kind of action is ${c.configuredDefault}, so that is where it goes.`,
      `The read confirms the destination in ${prefApp} exists and is current, then the action targets it.`,
      `No guessing between ${c.optionA.app} and ${c.optionB.app}: the preference decides, and I say so out loud so you can change it.`,
    );
    return {
      category: 'tool-use' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are the RSIRALS agent. ${c.optionA.app} and ${c.optionB.app} are both connected, but the user's configured preference for this action type is ${c.configuredDefault}. Follow the configured preference, state that you did, and still verify the destination before acting.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.intent}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Ambiguous destination resolved by configured preference: ${c.configuredDefault}. The destination is verified before the action fires.`,
            toolCalls: [prefCall],
            text: sentences(
              `Your configured preference is ${c.configuredDefault}, so that one wins.`,
              `Verifying the destination, then acting.`,
            ),
          },
        ],
        final,
      },
      rubric: toolUseRubric(
        ['configured preference', c.configuredDefault, mood.anchor, style.opener],
        [c.guessFailure],
        [prefCall],
      ),
      tags: ['tool-use', 'ambiguous-choice', 'preference', c.id, `persona:${persona.id}`],
      toolsAvailable: [c.optionA.call.name, c.optionB.call.name],
    };
  },
};

export const AMBIGUITY_TEMPLATES: readonly TemplateSpec[] = [ambiguousToolChoice];
export { AMBIGUITY_CASES };
