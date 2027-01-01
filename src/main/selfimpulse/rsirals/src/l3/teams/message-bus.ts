// Inter-agent message bus with budgets (MASS): routing table per topology,
// per-team message/round/token caps, full trace recording.

import { newId, estimateTokens } from '../base.js';
import { BudgetExceededError } from '../errors.js';
import type { RoleSpec, TeamMessage, TeamMessageBudget, TeamTopology } from '../types.js';

export interface BusSendOptions {
  readonly kind: TeamMessage['kind'];
  readonly round: number;
}

export interface BusState {
  readonly messagesSent: number;
  readonly tokensSpent: number;
  readonly round: number;
}

export class MessageBus {
  private readonly messages: TeamMessage[] = [];
  private tokensSpent = 0;
  private readonly budget: TeamMessageBudget;
  private topology: TeamTopology;

  constructor(topology: TeamTopology, budget: TeamMessageBudget) {
    this.topology = topology;
    this.budget = budget;
  }

  setTopology(topology: TeamTopology): void {
    this.topology = topology;
  }

  /** Role names a sender may address, respecting spec.canMessage and edges. */
  recipientsFor(sender: string): string[] {
    const spec = this.topology.roles.find((r) => r.name === sender);
    const edgeTargets = this.topology.edges.filter((e) => e.from === sender).map((e) => e.to);
    const allowed = new Set<string>();
    for (const t of edgeTargets) allowed.add(t);
    const canMessage = spec?.canMessage ?? [];
    if (canMessage === '*') {
      for (const r of this.topology.roles) if (r.name !== sender) allowed.add(r.name);
    } else {
      for (const t of canMessage) if (t !== sender) allowed.add(t);
    }
    return [...allowed];
  }

  canSend(from: string, to: string): boolean {
    return this.recipientsFor(from).includes(to);
  }

  /** Record a message after budget checks. Throws BudgetExceededError past caps. */
  record(
    from: string,
    to: string,
    content: string,
    kind: TeamMessage['kind'],
    round: number,
  ): TeamMessage {
    if (this.messages.length >= this.budget.maxMessages) {
      throw new BudgetExceededError({ scope: 'team.messages', limit: this.budget.maxMessages });
    }
    if (round > this.budget.maxRounds) {
      throw new BudgetExceededError({ scope: 'team.rounds', limit: this.budget.maxRounds });
    }
    const tokens = estimateTokens(content);
    if (this.tokensSpent + tokens > this.budget.maxTokens) {
      throw new BudgetExceededError({ scope: 'team.tokens', limit: this.budget.maxTokens, requested: tokens });
    }
    this.tokensSpent += tokens;
    const msg: TeamMessage = {
      id: newId('msg'),
      from,
      to,
      kind,
      content,
      round,
      tokens,
      at: Date.now(),
    };
    this.messages.push(msg);
    return msg;
  }

  /** Conversation history assembled for a role: messages addressed to it plus bus broadcasts. */
  historyFor(roleName: string, maxChars = 8000): string {
    const relevant = this.messages.filter((m) => m.to === roleName || (m.to === 'bus' && m.from !== roleName));
    return relevant
      .map((m) => `[r${m.round}] ${m.from} → ${m.to} (${m.kind}): ${m.content}`)
      .join('\n')
      .slice(-maxChars);
  }

  messagesBetween(a: string, b: string, round: number): readonly TeamMessage[] {
    return this.messages.filter(
      (m) => m.round === round && ((m.from === a && m.to === b) || (m.from === b && m.to === a)),
    );
  }

  /** Final answer: last message from any answer role, or from the highest-round synthesis. */
  finalAnswer(answerRoles: readonly string[]): string | undefined {
    const answerSet = new Set(answerRoles);
    const candidates = this.messages.filter((m) => answerSet.has(m.from) && m.kind !== 'task');
    return candidates.at(-1)?.content;
  }

  trace(): readonly TeamMessage[] {
    return [...this.messages];
  }

  state(): BusState {
    return { messagesSent: this.messages.length, tokensSpent: this.tokensSpent, round: this.currentRound() };
  }

  currentRound(): number {
    return this.messages.reduce((max, m) => Math.max(max, m.round), 0);
  }

  roleSpecs(): readonly RoleSpec[] {
    return this.topology.roles;
  }
}
