/**
 * Tool-use family 6 — tool-call minimization: the state the task needs is
 * already in the conversation; the gold answer makes exactly ONE call (the
 * mutation or read that is genuinely missing) and does not re-fetch known
 * state. The graded failure is the redundant re-read of information already
 * on the table.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import { commonParams, enumParam, idealFinal, moodById, personaById, sentences, styleById, userTurn } from '../kit.js';
import { toolUseRubric } from './shared.js';

interface MinimizationCase {
  readonly id: string;
  readonly intent: string;
  /** The one genuinely-missing call. */
  readonly singleCall: IdealToolCall;
  /** The state already present in the conversation. */
  readonly knownState: string;
  /** The re-fetch that must never happen. */
  readonly redundantRefetch: string;
  readonly keyword: string;
}

const MINIMIZATION_CASES: readonly MinimizationCase[] = [
  {
    id: 'thread-digest',
    intent: 'post this thread summary to the ops channel',
    singleCall: { name: 'slack.postMessage', args: { channel: 'ops', text: 'thread digest' } },
    knownState: 'the thread transcript you just pasted, with the three decisions already extracted',
    redundantRefetch: 're-read the thread history with slack.searchMessages first',
    keyword: 'already in our chat',
  },
  {
    id: 'event-from-notes',
    intent: 'book the review from my notes for Thursday at 15:00',
    singleCall: { name: 'gcalendar.createEvent', args: { title: 'design review', day: 'thursday', startMin: 900, durationMin: 45 } },
    knownState: 'the time, day and attendees are in the notes you pasted — the calendar only needs the write',
    redundantRefetch: 'list your events first to check what you just told me',
    keyword: 'notes you pasted',
  },
  {
    id: 'issue-from-report',
    intent: 'file the bug report I just wrote as an issue',
    singleCall: { name: 'github.createIssue', args: { repo: 'checkout', title: 'timeout on retry path' } },
    knownState: 'the full report text is in your message — nothing needs to be searched or fetched to file it',
    redundantRefetch: 'search existing issues before filing when you already checked duplicates yourself',
    keyword: 'your message',
  },
  {
    id: 'crm-update-from-call',
    intent: 'update the deal record with the call outcome we just discussed',
    singleCall: { name: 'salesforce.updateOpportunity', args: { opportunity: 'Meridian', stage: 'negotiation', notes: 'call outcome' } },
    knownState: 'the call outcome and the agreed next step are both in the recap above',
    redundantRefetch: 'query the opportunity record first to confirm what we both just wrote',
    keyword: 'recap above',
  },
  {
    id: 'doc-share-known-id',
    intent: 'share the Q3 deck with the finance channel',
    singleCall: { name: 'gdrive.shareFile', args: { file: 'q3-deck', role: 'reader' } },
    knownState: 'the deck id came from the link you pasted — the share call takes it directly',
    redundantRefetch: 'search the whole drive to find the file you already linked',
    keyword: 'link you pasted',
  },
  {
    id: 'teams-status-from-thread',
    intent: 'relay the incident status to the Teams war room',
    singleCall: { name: 'msgraph.sendChatMessage', args: { chat: 'war-room', text: 'incident status update' } },
    knownState: 'the status summary is the update you just typed — relay it as-is',
    redundantRefetch: 'fetch the incident board first to re-type what you already wrote',
    keyword: 'as-is',
  },
];

const MINIMIZATION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const toolCallMinimization: TemplateSpec = {
  id: 'tool-use.tool-call-minimization',
  category: 'tool-use',
  description:
    'Make the minimum tool calls: use state already present in the conversation, make exactly the one call that is genuinely missing, and never re-fetch what is on the table.',
  modes: ['personal', 'enterprise'],
  difficulty: MINIMIZATION_BAND,
  params: [enumParam('case', MINIMIZATION_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = MINIMIZATION_CASES.find((x) => x.id === ctx.params.case) ?? MINIMIZATION_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(MINIMIZATION_BAND.min, MINIMIZATION_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(
      persona,
      style,
      mood,
      `One call: ${c.singleCall.name}. Everything it needs is ${c.knownState} — already in our chat, not behind a re-fetch.`,
      `The inputs were on the table; the call only carried the action.`,
      `Minimal does not mean lazy — it means every call that fires earns its round trip.`,
    );

    return {
      category: 'tool-use' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent. Before calling a tool, check whether the conversation already contains the needed state; make exactly the calls that are genuinely missing. Re-fetching known state is a graded failure.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              `${c.intent} — everything you need should be right here in the conversation`,
            ),
          },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Needed state check: ${c.knownState} — present. Missing action: the one write. So exactly one call, and re-fetching state already on the table would be pure waste.`,
            toolCalls: [c.singleCall],
            text: sentences(
              `One call needed, and it is the ${c.singleCall.name} one.`,
              `No re-fetch: the inputs are ${c.knownState}.`,
            ),
          },
        ],
        final,
      },
      rubric: toolUseRubric(
        ['exactly one call', c.keyword, mood.anchor, style.opener],
        [c.redundantRefetch],
        [c.singleCall],
      ),
      tags: ['tool-use', 'minimization', c.id, `persona:${persona.id}`],
      toolsAvailable: [c.singleCall.name, 'slack.searchMessages', 'gdrive.listFiles', 'github.searchIssues'],
    };
  },
};

export const MINIMIZATION_TEMPLATES: readonly TemplateSpec[] = [toolCallMinimization];
export { MINIMIZATION_CASES };
