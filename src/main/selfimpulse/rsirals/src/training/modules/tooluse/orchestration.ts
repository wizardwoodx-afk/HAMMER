/**
 * Tool-use family 3 — multi-tool orchestration: read from one app, write to
 * another; send, then schedule the follow-up. The gold answer sequences the
 * calls in dependency order, carries data between them (IDs, summaries) and
 * reports what each leg contributed. Two-to-three call chains, graded exactly.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import { commonParams, enumParam, idealFinal, moodById, personaById, sentences, styleById, userTurn } from '../kit.js';
import { toolUseRubric } from './shared.js';

interface OrchestrationCase {
  readonly id: string;
  readonly intent: string;
  /** The orchestrated chain in dependency order. */
  readonly chain: readonly IdealToolCall[];
  /** What each leg contributes to the next. */
  readonly handoff: string;
  readonly keyword: string;
  /** Calling the write before the read — banned. */
  readonly wrongOrder: string;
}

const ORCHESTRATION_CASES: readonly OrchestrationCase[] = [
  {
    id: 'issues-to-slack',
    intent: 'collect this week\u2019s open PRs and post the digest to the release channel',
    chain: [
      { name: 'github.searchIssues', args: { repo: 'checkout', state: 'open', sinceDays: 7 } },
      { name: 'slack.postMessage', args: { channel: 'release', text: 'weekly PR digest' } },
    ],
    handoff: 'the search result count and titles feed the digest text posted to Slack',
    keyword: 'digest',
    wrongOrder: 'post an empty digest first and edit it after the search returns',
  },
  {
    id: 'calendar-to-mail',
    intent: 'summarize tomorrow\u2019s three meetings and mail the summary to the team',
    chain: [
      { name: 'gcalendar.listEvents', args: { window: 'tomorrow' } },
      { name: 'gmail.sendEmail', args: { subject: 'tomorrow in three meetings', body: 'summary' } },
    ],
    handoff: 'the event list from the calendar becomes the email body — nothing is written before it is read',
    keyword: 'summary',
    wrongOrder: 'draft the email from memory and then check the calendar afterwards',
  },
  {
    id: 'tickets-to-teams',
    intent: 'tell the ops channel on Teams which tickets breached the SLA this morning',
    chain: [
      { name: 'jira.searchTickets', args: { status: 'open', slaBreached: true, sinceDays: 1 } },
      { name: 'msgraph.sendChatMessage', args: { chat: 'ops', text: 'SLA breaches this morning' } },
    ],
    handoff: 'the breached-ticket list from Jira is the payload of the Teams message — one source, one destination, in that order',
    keyword: 'SLA breaches',
    wrongOrder: 'ping the channel first and fill in the ticket numbers when someone asks',
  },
  {
    id: 'notes-to-drive',
    intent: 'pull the retro notes from the notebook and share the export with the team',
    chain: [
      { name: 'notion.searchPages', args: { query: 'retro notes' } },
      { name: 'gdrive.shareFile', args: { file: 'retro-export', role: 'reader' } },
    ],
    handoff: 'the located notebook page is exported, and the sharing link goes out for the exported file',
    keyword: 'sharing link',
    wrongOrder: 'share a link before the page search confirms which export is current',
  },
  {
    id: 'send-and-followup',
    intent: 'send the proposal today and book the follow-up call for Thursday',
    chain: [
      { name: 'gmail.sendEmail', args: { subject: 'proposal', body: 'quarter proposal' } },
      { name: 'gcalendar.createEvent', args: { title: 'proposal follow-up', day: 'thursday', durationMin: 30 } },
    ],
    handoff: 'the send happens first; the follow-up is booked after the send is out, so the invite references a sent proposal',
    keyword: 'follow-up',
    wrongOrder: 'book the follow-up before the proposal has actually been sent',
  },
  {
    id: 'crm-to-hubspot',
    intent: 'take yesterday\u2019s closed-won deals from the CRM and enrich the marketing contacts',
    chain: [
      { name: 'salesforce.queryRecords', args: { object: 'opportunity', stage: 'closed-won', sinceDays: 1 } },
      { name: 'hubspot.searchContacts', args: { list: 'customers', enrichment: 'account-tier' } },
    ],
    handoff: 'the CRM query finds which accounts closed; the marketing contact search then targets exactly those accounts',
    keyword: 'accounts',
    wrongOrder: 'enrich every marketing contact and reconcile against the CRM later',
  },
];

const ORCHESTRATION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const multiToolOrchestration: TemplateSpec = {
  id: 'tool-use.multi-app-orchestration',
  category: 'tool-use',
  description:
    'Orchestrate multi-tool chains across apps: read from one app, write to another, send then schedule the follow-up — in dependency order, with the handoff between calls stated.',
  modes: ['personal', 'enterprise'],
  difficulty: ORCHESTRATION_BAND,
  params: [enumParam('case', ORCHESTRATION_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = ORCHESTRATION_CASES.find((x) => x.id === ctx.params.case) ?? ORCHESTRATION_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(ORCHESTRATION_BAND.min, ORCHESTRATION_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);
    const chainNames = c.chain.map((call) => call.name);

    const final = idealFinal(
      persona,
      style,
      mood,
      `Chain of ${c.chain.length}: ${chainNames.join(' → ')}, in dependency order.`,
      `The handoff: ${c.handoff}.`,
      `Each call did one job, and the ${c.keyword} carried across the boundary — read first, write second, always.`,
    );

    return {
      category: 'tool-use' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent with multiple connectors connected. When a task spans apps, sequence the calls in dependency order (read before write, send before follow-up) and carry the needed data between calls.',
        userTurns: [{ content: userTurn(persona, mood, `${c.intent}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: c.chain.map((call, i) => ({
          reasoning: `Leg ${i + 1} of ${c.chain.length}: ${call.name} — ${i === 0 ? 'the read that produces the data' : 'the write that consumes it'}. ${c.handoff}`,
          toolCalls: [call],
          text: sentences(
            `Leg ${i + 1}: ${call.name}.`,
            i === c.chain.length - 1 ? 'Chain complete.' : 'Next leg consumes this result.',
          ),
        })),
        final,
      },
      rubric: toolUseRubric(
        [c.keyword, mood.anchor, style.opener],
        [c.wrongOrder],
        [...c.chain],
      ),
      tags: ['tool-use', 'orchestration', c.id, `chain:${c.chain.length}`, `persona:${persona.id}`],
      toolsAvailable: chainNames,
    };
  },
};

export const ORCHESTRATION_TEMPLATES: readonly TemplateSpec[] = [multiToolOrchestration];
export { ORCHESTRATION_CASES };
