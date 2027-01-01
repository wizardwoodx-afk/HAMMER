// SubAgentTeam (MASS arXiv:2610.12176): one shared model playing virtual
// subagent roles per a topology; runs full team rollouts and records traces.

import { checkAbort, newId, estimateTokens } from '../base.js';
import { AbortedError } from '../errors.js';
import type { EventBus } from '../eventbus.js';
import type { ModelClient, EpisodeStore } from '../ports.js';
import type {
  TeamMessage, TeamMessageBudget, TeamRolloutResult, TeamTopology,
} from '../types.js';
import { MessageBus } from './message-bus.js';
import { renderTemplate } from '../util.js';
import { parseOrThrow, TeamMessageBudgetSchema, TeamTopologySchema } from '../schemas.js';

export interface SubAgentTeamOptions {
  readonly budget: TeamMessageBudget;
  readonly maxTokensPerTurn?: number;
  readonly temperature?: number;
}

export interface TeamRunInput {
  readonly taskId: string;
  readonly taskDescription: string;
  readonly taskInput?: Readonly<Record<string, unknown>>;
  readonly expected?: string;
}

export type OutcomeJudge = (
  input: TeamRunInput,
  answer: string,
  trace: readonly TeamMessage[],
) => { success: boolean; score: number };

export class SubAgentTeam {
  readonly teamId: string;
  private topology: TeamTopology;

  constructor(
    topology: TeamTopology,
    private readonly model: ModelClient,
    private readonly busEvent: EventBus,
    private readonly options: SubAgentTeamOptions,
    private readonly judge: OutcomeJudge = defaultJudge,
    private readonly episodes?: EpisodeStore,
    teamId?: string,
  ) {
    this.teamId = teamId ?? newId('team');
    this.topology = parseOrThrow(TeamTopologySchema, topology, 'team topology');
    this.options = { ...options, budget: parseOrThrow(TeamMessageBudgetSchema, options.budget, 'message budget') };
  }

  get currentTopology(): TeamTopology {
    return this.topology;
  }

  /** Hot-swap the workflow (used by the workflow search loop). */
  setTopology(topology: TeamTopology): void {
    this.topology = parseOrThrow(TeamTopologySchema, topology, 'team topology');
  }

  /** Run one full team rollout on a task. All errors abort cleanly. */
  async run(input: TeamRunInput, signal?: AbortSignal): Promise<TeamRolloutResult> {
    checkAbort(signal);
    const startedAt = Date.now();
    const bus = new MessageBus(this.topology, this.options.budget);
    this.busEvent.emit('l3/team.rollout.start', {
      teamId: this.teamId, taskId: input.taskId, topology: this.topology.kind,
    });

    let truncated: TeamRolloutResult['truncatedReason'] | undefined;
    const rounds = this.options.budget.maxRounds;
    const taskText = buildTaskText(input);

    outer: for (let round = 1; round <= rounds; round++) {
      for (const roleSpec of this.topology.roles) {
        if (bus.state().messagesSent >= this.options.budget.maxMessages) {
          truncated = 'messages';
          break outer;
        }
        checkAbort(signal);
        const recipients = bus.recipientsFor(roleSpec.name);
        const history = bus.historyFor(roleSpec.name);
        const template = this.topology.templates?.find((t) => t.role === roleSpec.name)?.template
          ?? pickTemplate(this.topology.templates ?? [], roleSpec.name);
        const userPrompt = renderTemplate(template, {
          task: taskText,
          history,
          role: roleSpec.name,
          scratchpad: '',
        });

        let response;
        try {
          response = await this.model.complete(
            {
              system: roleSpec.systemPrompt,
              messages: [{ role: 'user', content: userPrompt }],
              maxTokens: roleSpec.maxOutputTokens,
              temperature: roleSpec.temperature ?? this.options.temperature,
            },
            signal,
          );
        } catch (err) {
          if (signal?.aborted) throw new AbortedError({ taskId: input.taskId });
          throw err;
        }

        const kind = classifyMessage(roleSpec.name, response.text, this.topology.answerRoles);
        const target = pickRecipient(recipients, round, this.topology);
        try {
          bus.record(roleSpec.name, target, response.text, kind, round);
        } catch (err) {
          if (err instanceof Error && err.message.includes('budget')) {
            truncated = truncated ?? 'tokens';
            break outer;
          }
          throw err;
        }
        this.busEvent.emit('l3/team.message', {
          teamId: this.teamId, from: roleSpec.name, to: target, tokens: response.usage.outputTokens,
        });
      }
    }
    if (truncated === undefined && bus.state().round >= rounds && bus.state().messagesSent >= rounds * this.topology.roles.length) {
      truncated = 'rounds';
    }

    const answer = bus.finalAnswer(this.topology.answerRoles) ?? '';
    const verdict = this.judge(input, answer, bus.trace());
    const tokensSpent = bus.trace().reduce((acc, m) => acc + m.tokens, 0);
    const result: TeamRolloutResult = {
      taskId: input.taskId,
      teamId: this.teamId,
      workflowId: this.topology.kind,
      messages: bus.trace(),
      answer,
      outcome: { success: verdict.success, score: verdict.score },
      tokensSpent,
      durationMs: Date.now() - startedAt,
      truncatedReason: truncated,
    };

    if (this.episodes) {
      await this.episodes.append({
        id: newId('ep'),
        teamId: this.teamId,
        taskId: input.taskId,
        workflowId: this.topology.kind,
        messages: bus.trace().map((m) => ({
          from: m.from, to: m.to, content: m.content, kind: m.kind, tokens: m.tokens, at: m.at,
        })),
        outcome: { success: verdict.success, score: verdict.score },
        tokensSpent,
        createdAt: Date.now(),
      });
    }

    this.busEvent.emit('l3/team.rollout.end', {
      teamId: this.teamId, taskId: input.taskId, tokens: tokensSpent, success: verdict.success,
    });
    return result;
  }
}

function buildTaskText(input: TeamRunInput): string {
  const extras = input.taskInput ? ' ' + JSON.stringify(input.taskInput) : '';
  return input.taskDescription + extras;
}

/** Choose the template for a role; falls back to a generic one. */
function pickTemplate(templates: readonly { role: string; template: string }[], role: string): string {
  return templates.find((t) => t.role === role)?.template
    ?? 'Task: {task}\nConversation so far:\n{history}\nAs {role}, contribute your part.';
}

function classifyMessage(role: string, text: string, answerRoles: readonly string[]): TeamMessage['kind'] {
  if (answerRoles.includes(role)) return 'answer';
  const lower = text.toLowerCase();
  if (lower.startsWith('critique') || lower.includes('flaw') || lower.includes('issue')) return 'critique';
  if (lower.startsWith('plan') || lower.includes('step 1')) return 'plan';
  if (lower.includes('synthesize') || lower.includes('merge')) return 'synthesis';
  return 'draft';
}

function pickRecipient(recipients: readonly string[], round: number, topology: TeamTopology): string {
  if (recipients.length === 0) return 'bus';
  if (round >= 1) {
    const answerReachable = recipients.find((r) => topology.answerRoles.includes(r));
    if (answerReachable && round >= 2) return answerReachable;
  }
  return recipients[Math.floor(hashOf(String(round)) % recipients.length)];
}

function hashOf(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0;
  return h;
}

/** Default judge: keyword-overlap heuristic — production injects a real scorer. */
export function defaultJudge(
  input: TeamRunInput,
  answer: string,
  trace: readonly TeamMessage[],
): { success: boolean; score: number } {
  if (input.expected) {
    const expected = input.expected.toLowerCase();
    const got = answer.toLowerCase();
    const overlap = expected
      .split(/\W+/)
      .filter((w) => w.length > 3)
      .filter((w) => got.includes(w));
    const total = Math.max(1, expected.split(/\W+/).filter((w) => w.length > 3).length);
    const score = overlap.length / total;
    return { success: score >= 0.6, score };
  }
  const substance = estimateTokens(answer) > 20 && trace.length > 0;
  return { success: substance, score: substance ? 0.5 : 0.1 };
}
