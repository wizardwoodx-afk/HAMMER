/**
 * ImprovementReporter — windowed cycle reports for the L1 layer. Computes an
 * ImprovementReport (schema-validated) over an episode window: success-rate
 * delta vs the window baseline, skills created/deprecated, lessons learned and
 * token economics; renders a human-readable markdown summary consumed by the
 * CLI, the audit log and the L4 harness-evolution layer.
 */
import type { EpisodeRecord } from './schemas/episode.js';
import type { SkillEntry } from './schemas/skill.js';
import type { ImprovementReport, SelfModelSnapshot } from './schemas/analysis.js';
import { ImprovementReportSchema } from './schemas/analysis.js';
import { aggregateCostStats } from './episodes/token-budget.js';
import { nowIso } from './utils.js';
import type { L1CostModel } from './l1-config.js';

export interface ImprovementReportInput {
  /** Episodes inside the window (caller-scoped, e.g. via EpisodeIndex.query). */
  episodes: EpisodeRecord[];
  /** Skills present at report time. */
  skills: SkillEntry[];
  /** Skills created within the window (ids). */
  skillIdsCreated: string[];
  /** Skill ids deprecated/merged within the window. */
  skillIdsDeprecated: string[];
  /** Lessons (memory items) whose updatedAt falls inside the window. */
  lessonsInWindow: number;
  windowStart: string;
  windowEnd?: string;
  costModel?: L1CostModel;
}

/** Compute the schema-validated improvement report. */
export function buildImprovementReport(input: ImprovementReportInput): ImprovementReport {
  const episodes = input.episodes;
  const ordered = [...episodes].sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
  const half = Math.floor(ordered.length / 2);
  const baselineHalf = ordered.slice(0, half);
  const latestHalf = ordered.slice(half);
  const rateOf = (list: EpisodeRecord[]): number =>
    list.length === 0 ? 0 : list.filter((e) => e.outcome === 'success').length / list.length;
  const baseline = rateOf(baselineHalf);
  const latest = rateOf(latestHalf);
  const failureCounts = new Map<string, number>();
  for (const e of ordered) {
    if (e.outcome !== 'failure') continue;
    failureCounts.set(e.taskType, (failureCounts.get(e.taskType) ?? 0) + 1);
  }
  const costs = aggregateCostStats(ordered, input.costModel);
  const raw: ImprovementReport = {
    generatedAt: nowIso(),
    windowStart: input.windowStart,
    windowEnd: input.windowEnd ?? nowIso(),
    episodes: ordered.length,
    successRate: Number(rateOf(ordered).toFixed(3)),
    baselineSuccessRate: Number(baseline.toFixed(3)),
    deltaSuccess: Number((latest - baseline).toFixed(3)),
    skillsCreated: input.skillIdsCreated.length,
    skillsDeprecated: input.skillIdsDeprecated.length,
    lessonsLearned: input.lessonsInWindow,
    meanTokensPerEpisode: costs.meanTokensPerEpisode,
    topFailureTaskTypes: [...failureCounts.entries()]
      .map(([taskType, count]) => ({ taskType, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
  };
  const parsed = ImprovementReportSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid improvement report: ${issues}`);
  }
  return parsed.data;
}

/** Render the report (plus optional self-model snapshot) as markdown. */
export function renderReportMarkdown(
  report: ImprovementReport,
  selfModel?: SelfModelSnapshot | null,
  topSkills?: SkillEntry[],
): string {
  const lines: string[] = [];
  lines.push(`# L1 Improvement Report — ${report.windowStart} → ${report.windowEnd}`);
  lines.push('');
  lines.push(`- Episodes: **${report.episodes}**, success rate **${pct(report.successRate)}**`);
  lines.push(
    `- Trend: baseline ${pct(report.baselineSuccessRate)} → latest ${pct(
      clamp01(report.baselineSuccessRate + report.deltaSuccess),
    )} (**${sign(report.deltaSuccess)}**)`,
  );
  lines.push(`- Skills: +${report.skillsCreated} created, −${report.skillsDeprecated} deprecated`);
  lines.push(`- Lessons learned: ${report.lessonsLearned}`);
  lines.push(`- Mean tokens/episode: ${report.meanTokensPerEpisode}`);
  if (report.topFailureTaskTypes.length > 0) {
    lines.push('');
    lines.push('## Top failure task types');
    for (const f of report.topFailureTaskTypes) lines.push(`- ${f.taskType}: ${f.count}`);
  }
  if (selfModel) {
    lines.push('');
    lines.push('## Self-model');
    lines.push(`- Overall competence: **${pct(selfModel.overallSuccess)}**`);
    for (const c of selfModel.competencies.slice(0, 8)) {
      lines.push(
        `- ${c.taskType}: ema=${c.emaSuccess.toFixed(2)} (n=${c.episodesSeen}, streak=${c.currentFailureStreak})`,
      );
    }
    if (selfModel.regressing.length > 0) {
      lines.push(`- ⚠ regressing: ${selfModel.regressing.join(', ')}`);
    }
    if (selfModel.underobserved.length > 0) {
      lines.push(`- underobserved: ${selfModel.underobserved.join(', ')}`);
    }
  }
  if (topSkills && topSkills.length > 0) {
    lines.push('');
    lines.push('## Top skills by value');
    for (const s of topSkills.slice(0, 5)) {
      const apps = s.usage.applications;
      const rate = apps === 0 ? 0 : s.usage.successes / apps;
      lines.push(`- ${s.metadata.name}: ${apps} applications, success ${pct(rate)}, gain ${s.usage.meanRolloutGain.toFixed(2)}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

/** Compact JSON line for the audit log. */
export function renderReportLine(report: ImprovementReport): string {
  return [
    `episodes=${report.episodes}`,
    `success=${report.successRate}`,
    `delta=${report.deltaSuccess >= 0 ? '+' : ''}${report.deltaSuccess}`,
    `skills+${report.skillsCreated}`,
    `skills-${report.skillsDeprecated}`,
    `lessons=${report.lessonsLearned}`,
    `tokens/ep=${report.meanTokensPerEpisode}`,
  ].join(' ');
}

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}
function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
function sign(v: number): string {
  return `${v >= 0 ? '+' : ''}${v.toFixed(3)}`;
}
