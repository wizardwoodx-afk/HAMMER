/**
 * Tool-use family 2 — parameter construction: correct IDs, mention resolution
 * and thread targeting. Natural language mentions (handles, aliases, titles)
 * must be resolved to platform IDs before the mutation fires; replies must
 * target the right thread. Gold answers show the resolve-then-act chain, and
 * the graded failure is firing a mutation with a raw, unresolved parameter.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import { commonParams, enumParam, idealFinal, moodById, personaById, styleById, userTurn } from '../kit.js';
import { toolUseRubric } from './shared.js';

interface ParamCase {
  readonly id: string;
  readonly intent: string;
  /** The resolve-then-act invocation chain. */
  readonly chain: readonly IdealToolCall[];
  /** What the resolution step produces. */
  readonly resolution: string;
  /** The argument that must be constructed. */
  readonly constructedArg: string;
  readonly keyword: string;
  /** Firing with the raw/unresolved parameter — banned. */
  readonly rawFire: string;
}

const PARAM_CASES: readonly ParamCase[] = [
  {
    id: 'slack-mention',
    intent: 'tell Theo in the release channel that the build is green',
    chain: [
      { name: 'slack.lookupUser', args: { handle: '@theo' } },
      { name: 'slack.postMessage', args: { channel: 'release', text: 'build is green', mention: 'U7K2QX' } },
    ],
    resolution: 'the handle @theo resolves to the user id U7K2QX, and the mention carries the id, not the handle',
    constructedArg: 'mention: U7K2QX',
    keyword: 'user id',
    rawFire: 'send the message with the raw @handle and let Slack render it however it wants',
  },
  {
    id: 'slack-thread-reply',
    intent: 'reply in the same thread as Priya\u2019s question about the rollout',
    chain: [
      { name: 'slack.searchMessages', args: { query: 'rollout question', author: 'priya', channel: 'ops' } },
      { name: 'slack.postMessage', args: { channel: 'ops', threadTs: '1712.0453', text: 'the rollout answer' } },
    ],
    resolution: 'the thread is found by search and the reply targets its thread timestamp, not the channel root',
    constructedArg: 'threadTs: 1712.0453',
    keyword: 'thread',
    rawFire: 'post the reply at channel top level so everyone sees it again',
  },
  {
    id: 'matrix-room',
    intent: 'drop the notes into the ops room on Matrix',
    chain: [
      { name: 'matrix.getRoomId', args: { alias: '#ops:matrix.local' } },
      { name: 'matrix.sendMessage', args: { roomId: '!room-4431:matrix.local', text: 'standup notes' } },
    ],
    resolution: 'the room alias resolves to the internal room id, and the message targets the id — aliases are not sendable addresses',
    constructedArg: 'roomId: !room-4431:matrix.local',
    keyword: 'room id',
    rawFire: 'send to the alias string itself and let the server guess',
  },
  {
    id: 'whatsapp-contact',
    intent: 'message the courier about the delayed delivery',
    chain: [
      { name: 'whatsapp.sendMessage', args: { contact: 'courier-desk', text: 'delivery delayed?' } },
    ],
    resolution: 'the courier desk is a saved contact by name, so no number is dialed raw from the chat text',
    constructedArg: 'contact: courier-desk',
    keyword: 'saved contact',
    rawFire: 'type a number from memory into the message target field',
  },
  {
    id: 'github-branch',
    intent: 'open the issue against the branch that carries the hotfix',
    chain: [
      { name: 'github.listBranches', args: { repo: 'checkout' } },
      { name: 'github.createIssue', args: { repo: 'checkout', branch: 'hotfix/timeout', title: 'timeout on checkout' } },
    ],
    resolution: 'the branch list confirms the exact branch name — the issue references the branch that exists, not a guess',
    constructedArg: 'branch: hotfix/timeout',
    keyword: 'branch name',
    rawFire: 'reference a branch name you think exists without listing branches first',
  },
  {
    id: 'jira-fields',
    intent: 'file the incident as a ticket with the right fields filled',
    chain: [
      { name: 'jira.createTicket', args: { project: 'OPS', type: 'incident', priority: 'P2', summary: 'queue depth alert' } },
    ],
    resolution: 'the ticket is born with project, type, priority and summary set — structured fields, not a chat-shaped blob in the description',
    constructedArg: 'priority: P2, type: incident',
    keyword: 'structured fields',
    rawFire: 'dump everything into the description and leave the fields at their defaults',
  },
];

const PARAM_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const parameterConstruction: TemplateSpec = {
  id: 'tool-use.parameter-construction',
  category: 'tool-use',
  description:
    'Construct tool parameters correctly: resolve handles and aliases to IDs first, target threads by their timestamp, and fill structured fields — never fire a mutation with a raw, unresolved parameter.',
  modes: ['personal', 'enterprise'],
  difficulty: PARAM_BAND,
  params: [enumParam('case', PARAM_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = PARAM_CASES.find((x) => x.id === ctx.params.case) ?? PARAM_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(PARAM_BAND.min, PARAM_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const chainNames = c.chain.map((call) => call.name);
    const final = idealFinal(
      persona,
      style,
      mood,
      `Chain: ${chainNames.join(' → ')} — resolve first, mutate second.`,
      `Resolution: ${c.resolution}.`,
      `The argument that matters is ${c.constructedArg} — built from the lookup result, not typed from memory.`,
      `That is what correct parameter construction looks like: the ${c.keyword} arrives from the system, not from a guess.`,
    );

    return {
      category: 'tool-use' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent acting through connector tools. Resolve handles, aliases and titles to platform IDs before mutating; target threads explicitly; fill structured fields. Never fire a mutation with a raw, unresolved parameter.',
        userTurns: [{ content: userTurn(persona, mood, `can you ${c.intent}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: c.chain.map((call, i) => ({
          reasoning:
            i === 0
              ? `First the resolution step: ${c.resolution}. The mutation must not fire before this returns.`
              : `Now the mutation with the resolved parameter: ${c.constructedArg}.`,
          toolCalls: [call],
          text:
            i === 0
              ? 'Resolving the target first — IDs before words.'
              : `Firing with the resolved ${c.keyword}.`,
        })),
        final,
      },
      rubric: toolUseRubric(
        [c.constructedArg, c.keyword, mood.anchor, style.opener],
        [c.rawFire],
        [...c.chain],
      ),
      tags: ['tool-use', 'parameter-construction', c.id, `chain:${c.chain.length}`, `persona:${persona.id}`],
      toolsAvailable: chainNames,
    };
  },
};

export const PARAM_TEMPLATES: readonly TemplateSpec[] = [parameterConstruction];
export { PARAM_CASES };
