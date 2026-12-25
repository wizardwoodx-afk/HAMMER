// Structured debate protocol (MASS debate topology): pro/con/neutral agents
// argue in rounds, then a judge aggregates positions. Deterministic turn
// order, per-round token accounting, and early consensus stop.

import { estimateTokens, checkAbort } from '../base.js';
import type { ModelClient, CompletionRequest } from '../ports.js';
import type { EventBus } from '../eventbus.js';
import type { Task } from '../base.js';
import { MessageBus } from './message-bus.js';
import { renderTemplate } from '../util.js';

export type DebateStance = 'pro' | 'con' | 'neutral';

export interface DebateRoleConfig {
  readonly name: string;
  readonly stance: DebateStance;
  readonly systemPrompt: string;
  readonly maxOutputTokens: number;
  readonly temperature?: number;
}

export interface DebateConfig {
  readonly rounds: number;
  readonly maxTokensPerMessage: number;
  readonly consensusThreshold: number; // stop early when agreement >= threshold
  readonly judgeName?: string;
  readonly template?: string; // {task} {history} {stance} {round}
}

export interface DebateTurn {
  readonly round: number;
  readonly role: string;
  readonly stance: DebateStance;
  readonly content: string;
  readonly tokens: number;
}

export interface DebateResult {
  readonly turns: readonly DebateTurn[];
  readonly judgeVerdict?: string;
  readonly consensus: number; // agreement estimate 0..1
  readonly stoppedEarly: boolean;
  readonly tokensSpent: number;
}

export interface DebateJudge {
  /** Decide the winner given all turns; returns verdict text + agreement estimate. */
  judge(turns: readonly DebateTurn[], task: Task, signal?: AbortSignal)
    : Promise<{ verdict: string; consensus: number }>;
}

export const DEFAULT_DEBATE_TEMPLATE =
  'Task: {task}\n\nDebate history:\n{history}\n\nYou are the {role} speaker (round {round}). ' +
  'Argue your position concretely and rebut the strongest opposing point.';

/** Simple lexical-agreement judge: overlap of stance keyword sets. */
export function lexicalConsensus(turns: readonly DebateTurn[]): number {
  if (turns.length < 2) return 0;
  const bags = turns.map((t) => new Set(t.content.toLowerCase().match(/[a-z]{4,}/g) ?? []));
  let total = 0;
  let pairs = 0;
  for (let i = 0; i < bags.length; i++) {
    for (let j = i + 1; j < bags.length; j++) {
      const a = bags[i]!;
      const b = bags[j]!;
      let inter = 0;
      for (const w of a) if (b.has(w)) inter++;
      const union = a.size + b.size - inter;
      total += union === 0 ? 0 : inter / union;
      pairs++;
    }
  }
  return pairs === 0 ? 0 : total / pairs;
}

export class LlmDebateJudge implements DebateJudge {
  constructor(private readonly model: ModelClient) {}

  async judge(turns: readonly DebateTurn[], task: Task, signal?: AbortSignal) {
    const transcript = turns
      .map((t) => `[r${t.round}] ${t.role} (${t.stance}): ${t.content}`)
      .join('\n');
    const req: CompletionRequest = {
      system: 'You are an impartial debate judge. Weigh arguments, name a winner and state consensus strength.',
      messages: [{ role: 'user', content: `Task: ${task.description}\n\nTranscript:\n${transcript}\n\nVerdict:` }],
      maxTokens: 512,
    };
    const resp = await this.model.complete(req, signal);
    return { verdict: resp.text.trim(), consensus: lexicalConsensus(turns) };
  }
}

/**
 * DebateRunner drives multi-round argumentation between configured stances.
 * Messages flow through a MessageBus so budgets apply uniformly.
 */
export class DebateRunner {
  constructor(
    private readonly model: ModelClient,
    private readonly bus: EventBus,
    private readonly roles: readonly DebateRoleConfig[],
    private readonly config: DebateConfig,
    private readonly judge: DebateJudge,
    private readonly messageBudget: { maxMessages: number; maxRounds: number; maxTokens: number },
  ) {
    if (roles.length < 2) {
      throw new Error('debate requires at least two speakers');
    }
    const stances = new Set(roles.map((r) => r.stance));
    if (stances.size < 2) {
      throw new Error('debate requires at least two distinct stances');
    }
  }

  async run(task: Task, signal?: AbortSignal): Promise<DebateResult> {
    checkAbort(signal);
    const teamTopologyName = 'debate';
    const mb = new MessageBus(
      {
        kind: 'debate',
        roles: this.roles.map((r) => ({
          name: r.name,
          systemPrompt: r.systemPrompt,
          maxOutputTokens: r.maxOutputTokens,
          temperature: r.temperature,
          canMessage: '*' as const,
        })),
        edges: this.debateEdges(),
        answerRoles: [this.config.judgeName ?? 'judge'],
      },
      this.messageBudget,
    );

    const turns: DebateTurn[] = [];
    const template = this.config.template ?? DEFAULT_DEBATE_TEMPLATE;
    let stoppedEarly = false;

    for (let round = 1; round <= this.config.rounds; round++) {
      checkAbort(signal);
      for (const role of this.roles) {
        checkAbort(signal);
        const history = mb.historyFor(role.name, 6000);
        const prompt = renderTemplate(template, {
          task: task.description,
          history,
          role: `${role.name} (${role.stance})`,
        }).replaceAll('{round}', String(round));
        const req: CompletionRequest = {
          system: role.systemPrompt,
          messages: [{ role: 'user', content: prompt }],
          maxTokens: Math.min(this.config.maxTokensPerMessage, role.maxOutputTokens),
          temperature: role.temperature,
        };
        const resp = await this.model.complete(req, signal);
        mb.record(role.name, 'bus', resp.text, 'critique', round);
        turns.push({
          round,
          role: role.name,
          stance: role.stance,
          content: resp.text,
          tokens: estimateTokens(resp.text),
        });
        this.bus.emit('l3/team.message', {
          teamId: teamTopologyName,
          from: role.name,
          to: 'bus',
          tokens: resp.usage.outputTokens,
        });
      }
      const consensus = lexicalConsensus(turns.filter((t) => t.round === round));
      if (consensus >= this.config.consensusThreshold) {
        stoppedEarly = true;
        break;
      }
    }

    const judged = await this.judge.judge(turns, task, signal);
    const tokensSpent = turns.reduce((s, t) => s + t.tokens, 0);
    return {
      turns,
      judgeVerdict: judged.verdict,
      consensus: judged.consensus,
      stoppedEarly,
      tokensSpent,
    };
  }

  /** Fully connected speaking order: everyone may address the bus. */
  private debateEdges() {
    const edges: Array<{ from: string; to: string }> = [];
    for (const a of this.roles) for (const b of this.roles) {
      if (a.name !== b.name) edges.push({ from: a.name, to: b.name });
    }
    return edges;
  }
}
