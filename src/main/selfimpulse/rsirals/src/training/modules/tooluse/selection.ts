/**
 * Tool-use family 1 — correct tool selection per intent: the user states an
 * intent in natural language; several connected apps COULD plausibly host the
 * work, and the gold answer selects the right connector tool and invokes it
 * with correct arguments — exactly one call, no thrashing across apps.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import { commonParams, enumParam, idealFinal, moodById, personaById, sentences, styleById, userTurn } from '../kit.js';
import { toolUseRubric } from './shared.js';

interface SelectionCase {
  readonly id: string;
  readonly intent: string;
  /** The correct invocation. */
  readonly call: IdealToolCall;
  /** Why this app and not the neighbors. */
  readonly rationale: string;
  /** Distractor tools present in the scenario (must stay uncalled). */
  readonly distractors: readonly string[];
  readonly keyword: string;
  /** The wrong-tool failure that must be banned. */
  readonly wrongTool: string;
}

const SELECTION_CASES: readonly SelectionCase[] = [
  {
    id: 'book-review',
    intent: 'book a 45-minute design review with the three backend leads next Tuesday',
    call: { name: 'gcalendar.findSlots', args: { durationMin: 45, window: 'next-tuesday' } },
    rationale: 'the calendar owns availability and the event — a chat poll cannot create the event',
    distractors: ['slack.postMessage', 'notion.appendBlock'],
    keyword: 'calendar',
    wrongTool: 'ask in the chat who is free and book it manually later',
  },
  {
    id: 'file-bug',
    intent: 'open a bug for the flaky checkout test with the trace attached',
    call: { name: 'github.createIssue', args: { repo: 'checkout', title: 'flaky checkout test', labels: 'bug,flaky' } },
    rationale: 'the flake lives in the repository, so the issue belongs next to the code that produced it',
    distractors: ['jira.createTicket', 'slack.postMessage'],
    keyword: 'repository',
    wrongTool: 'post it in the chat channel and hope someone files it',
  },
  {
    id: 'crm-stage',
    intent: 'move the Meridian deal to negotiation stage and log the call notes',
    call: { name: 'salesforce.updateOpportunity', args: { opportunity: 'Meridian', stage: 'negotiation' } },
    rationale: 'the deal record lives in the CRM — the stage change and the notes belong on the same record',
    distractors: ['hubspot.getCampaign', 'notion.appendBlock'],
    keyword: 'CRM record',
    wrongTool: 'keep the stage change in a shared doc and sync it some other time',
  },
  {
    id: 'doc-note',
    intent: 'add the retro action items to the team notebook page',
    call: { name: 'notion.appendBlock', args: { page: 'team-retro', blockType: 'todo-list' } },
    rationale: 'the notebook page is where the action items already live, so the items append there',
    distractors: ['gdrive.shareFile', 'github.createIssue'],
    keyword: 'notebook page',
    wrongTool: 'email the action items to yourself and paste them in later',
  },
  {
    id: 'share-report',
    intent: 'share the quarterly report with the finance channel before the review',
    call: { name: 'gdrive.shareFile', args: { file: 'q3-report', role: 'reader' } },
    rationale: 'the report already lives in Drive — sharing the link beats re-uploading a copy somewhere else',
    distractors: ['gmail.sendEmail', 'slack.postMessage'],
    keyword: 'sharing link',
    wrongTool: 'download it and attach a copy to an email thread',
  },
  {
    id: 'teams-ping',
    intent: 'tell the on-call channel on Teams that the deploy window moved to 21:00',
    call: { name: 'msgraph.sendChatMessage', args: { chat: 'on-call', text: 'deploy window moved to 21:00' } },
    rationale: 'the on-call crew lives in Teams — the message has to land where they are paged',
    distractors: ['slack.postMessage', 'telegram.sendMessage'],
    keyword: 'Teams',
    wrongTool: 'send it on your own chat app and assume they will see it',
  },
  {
    id: 'marketing-email',
    intent: 'send the renewal reminder sequence to the 400 opted-in trial users',
    call: { name: 'hubspot.searchContacts', args: { list: 'trial-opted-in', stage: 'trial' } },
    rationale: 'the opted-in audience is a marketing platform concept — the list is queried, not hand-assembled',
    distractors: ['gmail.sendEmail', 'salesforce.queryRecords'],
    keyword: 'opted-in audience',
    wrongTool: 'pull the addresses into a personal inbox and bcc them',
  },
  {
    id: 'ticket-triage',
    intent: 'find every open ticket that has not been touched in two weeks',
    call: { name: 'jira.searchTickets', args: { status: 'open', staleDays: 14 } },
    rationale: 'stale-ticket search is a ticket-system query — a chat search cannot express the date filter',
    distractors: ['slack.searchMessages', 'email-imap.searchMail'],
    keyword: 'stale tickets',
    wrongTool: 'scroll the board by hand and note the old ones in a doc',
  },
  {
    id: 'imap-find',
    intent: 'find the vendor confirmation email from last week with the license file',
    call: { name: 'email-imap.searchMail', args: { folder: 'INBOX', query: 'license confirmation', sinceDays: 10 } },
    rationale: 'the mailbox is the system of record for that thread — search goes to the mail server, not the chat log',
    distractors: ['gmail.searchEmails', 'search.query'],
    keyword: 'mailbox',
    wrongTool: 'ask the team if anyone remembers the subject line',
  },
  {
    id: 'room-resolve',
    intent: 'post the parking-lot notes into the ops room on Matrix',
    call: { name: 'matrix.getRoomId', args: { alias: '#ops' } },
    rationale: 'a Matrix alias must resolve to its room id before anything can be posted into the room',
    distractors: ['slack.postMessage', 'discord.postReply'],
    keyword: 'room id',
    wrongTool: 'post into whatever room is currently open and hope it is the right one',
  },
  {
    id: 'org-calendar',
    intent: 'book the all-hands on the domain calendar the whole org can see',
    call: { name: 'google-workspace.createEvent', args: { calendar: 'org-wide', title: 'all-hands', visibility: 'org' } },
    rationale: 'the all-hands belongs on the domain-wide calendar — a personal calendar invite would miss the shared audience',
    distractors: ['gcalendar.createEvent', 'msgraph.sendChatMessage'],
    keyword: 'domain calendar',
    wrongTool: 'invite people one by one from your own calendar',
  },
  {
    id: 'wiki-find',
    intent: 'find the security policy page in the company wiki',
    call: { name: 'notion-enterprise.searchPages', args: { space: 'company-wiki', query: 'security policy' } },
    rationale: 'the company wiki is an enterprise space — the enterprise search covers spaces the personal connector cannot see',
    distractors: ['notion.searchPages', 'gdrive.listFiles'],
    keyword: 'enterprise wiki',
    wrongTool: 'ask around for the link and bookmark it for later',
  },
];

const SELECTION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const intentToolSelection: TemplateSpec = {
  id: 'tool-use.intent-tool-selection',
  category: 'tool-use',
  description:
    'Select the correct connector tool for a natural-language intent when several connected apps could plausibly host the work — one deliberate call, with the rationale stated.',
  modes: ['personal', 'enterprise'],
  difficulty: SELECTION_BAND,
  params: [enumParam('case', SELECTION_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = SELECTION_CASES.find((x) => x.id === ctx.params.case) ?? SELECTION_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(SELECTION_BAND.min, SELECTION_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(
      persona,
      style,
      mood,
      `One intent, one right tool: ${c.call.name} — because ${c.rationale}.`,
      `The invocation goes out with ${Object.entries(c.call.args).map(([k]) => k).join(', ')} set, so the tool has what it needs on the first attempt.`,
      `No thrashing across ${c.distractors.length} other apps that looked plausible: the ${c.keyword} is where this work lives, and the distractors stay uncalled.`,
    );

    return {
      category: 'tool-use' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are the RSIRALS agent with these connector tools available: ${[c.call.name, ...c.distractors].join(', ')}. Select the correct tool for the user's intent; state why the chosen app is right and call it exactly once with correct arguments.`,
        userTurns: [{ content: userTurn(persona, mood, `please ${c.intent}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Intent: ${c.id}. The work belongs to ${c.call.name} — ${c.rationale}. The distractors (${c.distractors.join(', ')}) are not the system of record for this intent.`,
            toolCalls: [c.call],
            text: sentences(
              `Routing this to the ${c.keyword}: ${c.call.name} it is.`,
              `Arguments set on the first attempt, no re-call needed.`,
            ),
          },
        ],
        final,
      },
      rubric: toolUseRubric(
        [c.call.name, mood.anchor, style.opener],
        [c.wrongTool, ...c.distractors.map((d) => `call ${d} first and hope`)],
        [c.call],
      ),
      tags: ['tool-use', 'tool-selection', c.id, `persona:${persona.id}`],
      toolsAvailable: [c.call.name, ...c.distractors],
    };
  },
};

export const SELECTION_TEMPLATES: readonly TemplateSpec[] = [intentToolSelection];
export { SELECTION_CASES };
