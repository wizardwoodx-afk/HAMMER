/**
 * Action risk scoring for HITL routing. Combines weighted signals — action
 * kind, blast radius (paths touched), spend, destructive patterns in diffs,
 * novelty (first-seen tool/config) — into a 0..1 score mapped to
 * low/medium/high/critical. Low risk auto-approves; high+ routes to humans.
 */
export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface RiskSignal {
  name: string;
  /** Contribution 0..1. */
  weight: number;
  detail: string;
}

export interface RiskAssessment {
  score: number;
  level: RiskLevel;
  signals: RiskSignal[];
  /** Whether the action may be auto-approved under current policy. */
  autoApprovable: boolean;
}

export interface RiskScorerOptions {
  /** Auto-approve threshold (default 0.25). */
  autoApproveBelow?: number;
  /** Level cut points. */
  levels?: { medium: number; high: number; critical: number };
}

const DEFAULT_LEVELS = { medium: 0.35, high: 0.6, critical: 0.85 };

/** Destructive shell patterns (rm -rf, dd, fork bombs, chmod 777...). */
const DESTRUCTIVE_PATTERNS: ReadonlyArray<RegExp> = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b/,
  /\bdd\s+if=/,
  /:\(\)\s*\{\s*:\|:&\s*\};:/,
  /\bchmod\s+-R?\s*777\b/,
  /\bmkfs\b|\bshutdown\b|\breboot\b/,
  />\s*\/dev\/sd[a-z]/,
  /\bgit\s+push\s+.*\s+--force\b/,
];

/** Sensitive path prefixes (blast radius amplifiers). */
const SENSITIVE_PATHS = ['config/', 'configs/', 'src/core/', 'policy', '.env', 'security/', 'infra/'];

export function levelForScore(score: number, levels: { medium: number; high: number; critical: number }): RiskLevel {
  if (score >= levels.critical) return 'critical';
  if (score >= levels.high) return 'high';
  if (score >= levels.medium) return 'medium';
  return 'low';
}

/** Map a 0..1 score to the coarser level scale (exported for reuse). */
export function scoreToLevel(score: number): RiskLevel {
  return levelForScore(score, DEFAULT_LEVELS);
}

export class RiskScorer {
  constructor(private readonly opts: RiskScorerOptions = {}) {}

  /** Score an action descriptor. Pure over inputs (no I/O). */
  score(input: {
    kind: string;
    name: string;
    params: Record<string, unknown>;
    paths?: string[];
    spend?: number;
    diffText?: string;
    /** Tools/actions seen before (novelty detection). */
    knownActions?: ReadonlySet<string>;
    /** Prior policy denials for this name raise risk. */
    priorDenials?: number;
  }): RiskAssessment {
    const signals: RiskSignal[] = [];

    // Kind base risk.
    const kindBase: Record<string, number> = {
      'tool-call': 0.15,
      'patch-apply': 0.3,
      command: 0.35,
      network: 0.25,
      'policy-update': 0.7,
      'skill-promote': 0.3,
      'variant-promote': 0.45,
      other: 0.2,
    };
    signals.push({ name: 'kind', weight: kindBase[input.kind] ?? 0.2, detail: `base risk for kind '${input.kind}'` });

    // Destructive command/diff patterns.
    const text = [String(input.params.command ?? ''), input.diffText ?? '', String(input.params.patch ?? '')].join('\n');
    const destructive = DESTRUCTIVE_PATTERNS.filter((re) => re.test(text));
    if (destructive.length > 0) {
      signals.push({ name: 'destructive-pattern', weight: 0.8, detail: `${destructive.length} destructive pattern(s) matched` });
    }

    // Sensitive paths.
    const sensitive = (input.paths ?? []).filter((p) => SENSITIVE_PATHS.some((s) => p.startsWith(s) || p.includes(`/${s}`)));
    if (sensitive.length > 0) {
      signals.push({ name: 'sensitive-path', weight: 0.5, detail: `sensitive paths: ${sensitive.slice(0, 5).join(', ')}` });
    }

    // Novel action never seen before.
    if (input.knownActions && !input.knownActions.has(input.name)) {
      signals.push({ name: 'novel-action', weight: 0.3, detail: `action '${input.name}' never executed before` });
    }

    // Spend.
    if (input.spend !== undefined && input.spend > 0) {
      const spendSignal = Math.min(0.6, Math.log10(1 + input.spend) / 4);
      signals.push({ name: 'spend', weight: spendSignal, detail: `spend ${input.spend}` });
    }

    // Prior denials.
    if (input.priorDenials && input.priorDenials > 0) {
      signals.push({ name: 'prior-denials', weight: Math.min(0.4, input.priorDenials * 0.1), detail: `${input.priorDenials} prior denials` });
    }

    // Diff size (large patches = large blast radius).
    if (input.diffText) {
      const changed = input.diffText.split('\n').filter((l) => /^[+-]/.test(l) && !/^[+-]{3}/.test(l)).length;
      if (changed > 200) signals.push({ name: 'large-diff', weight: 0.4, detail: `${changed} changed lines` });
      else if (changed > 50) signals.push({ name: 'large-diff', weight: 0.2, detail: `${changed} changed lines` });
    }

    // Combine: max-signal dominance with additive tail.
    const weights = signals.map((s) => s.weight);
    const score = weights.length === 0 ? 0 : Math.min(1, Math.max(...weights) * 0.7 + (weights.reduce((a, b) => a + b, 0) - Math.max(...weights)) * 0.15);
    const levels = this.opts.levels ?? DEFAULT_LEVELS;
    const level = levelForScore(score, levels);
    return {
      score,
      level,
      signals,
      autoApprovable: score < (this.opts.autoApproveBelow ?? DEFAULT_LEVELS.medium) && destructive.length === 0 && sensitive.length === 0,
    };
  }
}
