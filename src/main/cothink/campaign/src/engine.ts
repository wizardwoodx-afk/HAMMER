import { milestoneFanDecompose } from './tree/milestone-fan';
import { riskyFirstDecompose } from './tree/risky-first';
import { stepCheckpointRun, stepCheckpointAgrees } from './journal/step-checkpoint';
import { truthRowRun } from './journal/truth-row';
import { velocityBaselineRun } from './forecast/velocity-baseline';
import { requiredRateRun } from './forecast/required-rate';
import { overcommitAlarmRun } from './forecast/overcommit-alarm';
import { riskRegisterRun } from './stakes/risk-register';
import { stallTriageRun } from './recover/stall-triage';
import type { CampaignObjective, MilestoneNode } from './tree/types';
import type { CampaignCheckpoint, JournalRow } from './journal/types';
import { weeklyReviewRun } from './rollup/weekly-review';
import { treeDiagnostics, depsDiagnostics, journalDiagnostics, forecastDiagnostics, rollupDiagnostics, recoverDiagnostics, stakesDiagnostics } from './facades-diagnostics';

export const CAMPAIGN_VERSION = '8.0.0';

/** One running campaign: objective, tree, truth row, checkpoints, pace. */
export interface Campaign {
  readonly id: string;
  readonly objective: string;
  readonly scale: 'week' | 'month' | 'quarter';
  readonly openedAt: number;
  readonly deadlineAt: number;
  readonly milestones: MilestoneNode[];
  readonly checkpoints: CampaignCheckpoint[];
  truthRow: JournalRow | null;
  readonly patternId: string;
  readonly weeklySpoons: number;
}

/** The facade the engine holds. */
export class CampaignEngine {
  private readonly campaigns = new Map<string, Campaign>();
  private counter = 0;

  /** Open a campaign: decompose the objective and start the truth row. */
  open(objective: string, scale: Campaign['scale'], deadlineAt: number, weeklySpoons: number, at: number, pattern?: 'milestone-fan' | 'risky-first'): Campaign {
    this.counter++;
    const obj: CampaignObjective = { id: 'obj-' + String(this.counter), title: objective, at };
    const count = scale === 'week' ? 4 : scale === 'month' ? 6 : 9;
    const decompose = pattern === 'risky-first' ? riskyFirstDecompose : milestoneFanDecompose;
    const nodes = decompose(obj, count, at).map((node, index) => ({
      id: node.id,
      title: node.title,
      spoonCost: node.spoonCost,
      progress: 0,
      order: index,
    }));
    const campaign: Campaign = {
      id: 'campaign-' + String(this.counter) + '-' + String(at),
      objective,
      scale,
      openedAt: at,
      deadlineAt,
      milestones: nodes,
      checkpoints: [],
      truthRow: null,
      patternId: pattern === 'risky-first' ? 'risky-first' : 'milestone-fan',
      weeklySpoons,
    };
    this.campaigns.set(campaign.id, campaign);
    return campaign;
  }

  /** Write a checkpoint for a step, advancing the truth row atomically. */
  checkpoint(campaignId: string, stepId: string, resumeNote: string, stateHash: string, at: number): JournalRow | null {
    const campaign = this.campaigns.get(campaignId);
    if (!campaign) return null;
    const checkpoint: CampaignCheckpoint = {
      id: 'chk-' + String(campaign.checkpoints.length + 1) + '-' + String(at),
      stepId,
      at,
      stateHash,
      resumeNote,
    };
    campaign.checkpoints.push(checkpoint);
    const row = stepCheckpointRun(campaign.checkpoints, campaign.truthRow, at);
    campaign.truthRow = truthRowRun(campaign.checkpoints, campaign.truthRow, at);
    return row;
  }

  /** Advance one milestone's progress and roll the tree up. */
  progress(campaignId: string, milestoneId: string, delta: number): number | null {
    const campaign = this.campaigns.get(campaignId);
    if (!campaign) return null;
    const milestone = campaign.milestones.find((node) => node.id === milestoneId);
    if (!milestone) return null;
    const mutable: { id: string; title: string; spoonCost: number; progress: number; order?: number }[] = campaign.milestones.map((node) => ({ ...node }));
    const target = mutable.find((node) => node.id === milestoneId);
    if (target) target.progress = Math.max(0, Math.min(1, target.progress + delta));
    (campaign as { milestones: MilestoneNode[] }).milestones = mutable;
    const total = mutable.reduce((sum, node) => sum + node.spoonCost, 0);
    const done = mutable.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
    return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
  }

  /** Pace forecast for one campaign. */
  forecast(campaignId: string, at: number): { band: string; requiredWeeklySpoons: number; ratio: number; lines: readonly string[] } | null {
    const campaign = this.campaigns.get(campaignId);
    if (!campaign) return null;
    const remaining = campaign.milestones.reduce((sum, node) => sum + node.spoonCost * (1 - node.progress), 0);
    const input = { remainingSpoons: remaining, observedWeeklySpoons: campaign.weeklySpoons, deadlineAt: campaign.deadlineAt };
    const baseline = velocityBaselineRun(input, at);
    const required = requiredRateRun(input, at);
    const alarm = overcommitAlarmRun(input, at);
    return {
      band: required.band,
      requiredWeeklySpoons: required.requiredWeeklySpoons,
      ratio: required.ratio,
      lines: [...baseline.lines, ...required.lines, ...alarm.lines],
    };
  }

  /** Weekly review pass for one campaign. */
  review(campaignId: string, at: number): readonly string[] | null {
    const campaign = this.campaigns.get(campaignId);
    if (!campaign) return null;
    const items = campaign.milestones.map((node) => node.title + ' at ' + String(Math.round(node.progress * 100)) + '%');
    const report = weeklyReviewRun({ items, at }, at);
    return report.lines;
  }

  /** Risk register pass for one campaign. */
  risks(campaignId: string, at: number): readonly string[] | null {
    const campaign = this.campaigns.get(campaignId);
    if (!campaign) return null;
    const items = campaign.milestones.filter((node) => node.progress < 1).map((node) => node.title);
    const report = riskRegisterRun({ items, at }, at);
    return report.lines;
  }

  /** Stall triage for one campaign. */
  triage(campaignId: string, at: number): readonly string[] | null {
    const campaign = this.campaigns.get(campaignId);
    if (!campaign) return null;
    const stalled = at - (campaign.truthRow?.lastCheckAt ?? campaign.openedAt) > 7 * 86_400_000;
    const report = stallTriageRun({ items: [stalled ? 'stalled past 7d' : 'on rhythm'], at }, at);
    return report.lines;
  }

  /** Journal honesty check: does the truth row agree with checkpoints? */
  journalHonest(campaignId: string): boolean | null {
    const campaign = this.campaigns.get(campaignId);
    if (!campaign) return null;
    if (!campaign.truthRow) return true;
    return stepCheckpointAgrees(campaign.truthRow, campaign.checkpoints);
  }

  /** Active campaigns. */
  active(): readonly Campaign[] {
    return [...this.campaigns.values()];
  }

  /** Family diagnostics. */
  diagnostics(): { version: string; campaigns: number; families: number } {
    const familyDiags = [treeDiagnostics(), depsDiagnostics(), journalDiagnostics(), forecastDiagnostics(), rollupDiagnostics(), recoverDiagnostics(), stakesDiagnostics()];
    return {
      version: CAMPAIGN_VERSION,
      campaigns: this.campaigns.size,
      families: familyDiags.reduce((sum, entries) => sum + entries.length, 0),
    };
  }
}
