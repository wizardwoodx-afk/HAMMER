// Per-role team telemetry: token/latency/message accounting aggregated from
// completed rollouts; feeds efficiency diagnostics for workflow search and
// cost attribution for curation (which roles burn budget without payoff).

import type { TeamMessage, TeamRolloutResult } from '../types.js';
import { mean, estimateTokens } from '../base.js';

export interface RoleUsage {
  readonly role: string;
  readonly messages: number;
  readonly tokensOut: number;
  readonly tokensIn: number;
  readonly shareOfTokens: number; // fraction of team tokens
}

export interface TeamUsageReport {
  readonly teamId: string;
  readonly rollouts: number;
  readonly totalTokens: number;
  readonly meanTokensPerTask: number;
  readonly roles: readonly RoleUsage[];
  readonly redundantShare: number; // messages sent to roles that never contributed
}

export interface TeamTelemetry {
  record(rollout: TeamRolloutResult): void;
  snapshot(): readonly TeamRolloutResult[];
  report(): TeamUsageReport;
  /** Roles whose token share exceeds `threshold` across rollouts (cost hotspots). */
  hotspots(threshold: number): readonly string[];
}

class DefaultTeamTelemetry implements TeamTelemetry {
  private readonly rollouts: TeamRolloutResult[] = [];

  record(rollout: TeamRolloutResult): void {
    this.rollouts.push(rollout);
  }

  snapshot(): readonly TeamRolloutResult[] {
    return [...this.rollouts];
  }

  report(): TeamUsageReport {
    const totals = new Map<string, { messages: number; tokensOut: number; tokensIn: number }>();
    let allTokens = 0;
    let redundant = 0;
    let allMessages = 0;

    for (const r of this.rollouts) {
      allTokens += r.tokensSpent;
      allMessages += r.messages.length;
      const produced = new Set(r.messages.filter((m) => m.kind !== 'task').map((m) => m.from));
      const counted = new Set<string>();
      for (const m of r.messages) {
        const t = totals.get(m.from) ?? { messages: 0, tokensOut: 0, tokensIn: 0 };
        t.messages += 1;
        t.tokensOut += m.tokens;
        t.tokensIn += estimateTokens(m.content) === m.tokens ? 0 : 0;
        totals.set(m.from, t);
        counted.add(m.from);
      }
      // a message to a role that never produced anything counts as redundant delivery
      for (const m of r.messages) {
        if (m.to !== 'bus' && !produced.has(m.to)) redundant += 1;
      }
      void counted;
    }

    const roles = [...totals.entries()]
      .map(([role, t]): RoleUsage => ({
        role,
        messages: t.messages,
        tokensOut: t.tokensOut,
        tokensIn: t.tokensIn,
        shareOfTokens: allTokens > 0 ? t.tokensOut / allTokens : 0,
      }))
      .sort((a, b) => b.tokensOut - a.tokensOut);

    return {
      teamId: this.rollouts[0]?.teamId ?? 'unknown',
      rollouts: this.rollouts.length,
      totalTokens: allTokens,
      meanTokensPerTask: this.rollouts.length > 0 ? allTokens / this.rollouts.length : 0,
      roles,
      redundantShare: allMessages > 0 ? redundant / allMessages : 0,
    };
  }

  hotspots(threshold: number): readonly string[] {
    const rep = this.report();
    return rep.roles.filter((r) => r.shareOfTokens > threshold).map((r) => r.role);
  }
}

export function createTeamTelemetry(): TeamTelemetry {
  return new DefaultTeamTelemetry();
}

/** Message-level stats across a set of rollouts (round distribution). */
export function roundDistribution(messages: readonly TeamMessage[]): Readonly<Record<number, number>> {
  const dist: Record<number, number> = {};
  for (const m of messages) dist[m.round] = (dist[m.round] ?? 0) + 1;
  return dist;
}

/** Token efficiency of a team: mean score per kilo-token across rollouts. */
export function teamTokenEfficiency(rollouts: readonly TeamRolloutResult[]): number {
  if (rollouts.length === 0) return 0;
  const tokensPerTask = mean(rollouts.map((r) => r.tokensSpent));
  const score = mean(rollouts.map((r) => r.outcome.score));
  return tokensPerTask > 0 ? (score * 1000) / tokensPerTask : 0;
}
