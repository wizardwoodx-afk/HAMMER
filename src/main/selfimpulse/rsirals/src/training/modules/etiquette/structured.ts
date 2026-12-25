/**
 * Etiquette family 5 — structured destinations: the request arrives in chat,
 * but the artifact belongs in a structured system (a Jira ticket with typed
 * fields, a GitHub issue following the repository template). The gold answer
 * fills the structured fields (project, type, priority, components — or the
 * issue template sections) instead of pasting a chat-shaped prose blob, and
 * posts the link back into the chat. The graded failure is the blob.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { Channel, Difficulty } from '../../schema.js';
import { moodById, personaById, styleById } from '../kit.js';
import { etiquetteFinal, etiquetteParams, etiquetteRubric } from './shared.js';

interface StructuredCase {
  readonly id: string;
  readonly destination: 'jira' | 'github';
  readonly ask: string;
  /** The structured call with typed fields / template sections. */
  readonly structuredCall: IdealToolCall;
  /** What the fields carry. */
  readonly fields: string;
  /** The chat-side note that carries the link back. */
  readonly linkBack: string;
  readonly keyword: string;
  /** The prose blob that must be banned. */
  readonly blob: string;
}

const STRUCTURED_CASES: readonly StructuredCase[] = [
  {
    id: 'jira-incident',
    destination: 'jira',
    ask: 'the queue is backing up again — get this tracked before it becomes an outage',
    structuredCall: { name: 'jira.createTicket', args: { project: 'OPS', type: 'incident', priority: 'P2', summary: 'queue depth above threshold', component: 'ingest' } },
    fields: 'type=incident, priority=P2, component=ingest, summary=queue depth above threshold — typed fields, each one load-bearing for triage',
    linkBack: 'the chat gets one line with the ticket key, not the ticket itself',
    keyword: 'typed fields',
    blob: 'dump the whole chat conversation into the description and leave every field at its default',
  },
  {
    id: 'jira-task',
    destination: 'jira',
    ask: 'track the onboarding doc refresh as something with an owner',
    structuredCall: { name: 'jira.createTicket', args: { project: 'DOCS', type: 'task', priority: 'P3', summary: 'onboarding doc refresh', assignee: 'docs-owner' } },
    fields: 'type=task, priority=P3, assignee=docs-owner, summary=onboarding doc refresh — an owner and a size, which is what "tracked" means',
    linkBack: 'one line back in chat with the key and the owner',
    keyword: 'an owner and a size',
    blob: 'create it with an empty summary and no owner, the description can explain everything',
  },
  {
    id: 'github-bug',
    destination: 'github',
    ask: 'file the flaky retry test so it stops living in this thread',
    structuredCall: { name: 'github.createIssue', args: { repo: 'checkout', title: 'flaky retry-path test', labels: 'bug,flaky', template: 'bug-report' } },
    fields: 'the bug-report template filled in — steps, expected, actual, the failing build link — labels bug and flaky',
    linkBack: 'the thread gets the issue link so the discussion can point at one home',
    keyword: 'bug-report template',
    blob: 'ignore the template and paste the raw error text with no reproduction steps',
  },
  {
    id: 'github-feature',
    destination: 'github',
    ask: 'open the request for the CSV export option so it stops being a hallway idea',
    structuredCall: { name: 'github.createIssue', args: { repo: 'checkout', title: 'CSV export option', labels: 'enhancement', template: 'feature-request' } },
    fields: 'the feature-request template — the problem, the proposed shape, the users it serves — labelled enhancement',
    linkBack: 'one line with the issue link, so the hallway conversation has a permanent home',
    keyword: 'feature-request template',
    blob: 'one freeform paragraph with no template sections, filed as uncategorised',
  },
  {
    id: 'jira-approval',
    destination: 'jira',
    ask: 'the vendor renewal needs a paper trail before finance will look at it',
    structuredCall: { name: 'jira.createTicket', args: { project: 'PROC', type: 'approval', priority: 'P3', summary: 'vendor renewal sign-off', amount: 'over-cap' } },
    fields: 'type=approval, priority=P3, amount band=over-cap, summary=vendor renewal sign-off — the fields finance sorts by exist and are filled',
    linkBack: 'the procurement channel gets the key, and the renewal now has one canonical trail',
    keyword: 'the fields finance sorts by',
    blob: 'describe the renewal in prose and let finance guess the amount band from the wording',
  },
];

const STRUCTURED_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const structuredDestinations: TemplateSpec = {
  id: 'channel-etiquette.structured-destinations',
  category: 'channel-etiquette',
  description:
    'File chat-born work into structured destinations properly: Jira tickets with typed fields and GitHub issues following the repository template — with one line and a link back in chat instead of a pasted prose blob.',
  modes: ['personal', 'enterprise'],
  difficulty: STRUCTURED_BAND,
  params: etiquetteParams(STRUCTURED_CASES.map((c) => c.id)),
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = STRUCTURED_CASES.find((x) => x.id === ctx.params.case) ?? STRUCTURED_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(STRUCTURED_BAND.min, STRUCTURED_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = etiquetteFinal(
      persona,
      style,
      mood,
      `Filed where it lives — ${c.destination === 'jira' ? 'a Jira ticket' : 'a GitHub issue'} — and it carries ${c.fields}.`,
      `Back in chat: ${c.linkBack}. The structure is what makes it findable next month; the link is what makes it usable today.`,
      `A chat-shaped blob in a structured system is invisible to every workflow that depends on the fields, so the fields get filled first, always.`,
    );

    return {
      category: 'channel-etiquette' as const,
      mode: 'both',
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent filing chat-born work into structured systems. Fill the typed fields (Jira) or the issue template (GitHub) instead of pasting prose, and return one line with the link to the chat. Structured systems fed blobs are a graded failure.',
        userTurns: [{ content: `${persona.opener} ${c.ask} ${mood.cue}` }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Destination is structured (${c.destination}): the value is in the fields (${c.fields}). The call fills them; a prose blob would make the record invisible to triage, sort and search.`,
            toolCalls: [c.structuredCall],
            text: `Filing it with the ${c.keyword} filled — the chat keeps a one-line pointer, not a copy.`,
          },
        ],
        final,
      },
      rubric: etiquetteRubric(
        [c.keyword, mood.anchor, style.opener],
        [c.blob],
        [c.structuredCall],
      ),
      tags: ['etiquette', 'structured-destination', c.destination, c.id, `persona:${persona.id}`],
      channel: 'slack' as Channel,
      etiquetteRule: 'fill the structured fields; return one line and a link to chat',
    };
  },
};

export const STRUCTURED_TEMPLATES: readonly TemplateSpec[] = [structuredDestinations];
export { STRUCTURED_CASES };
