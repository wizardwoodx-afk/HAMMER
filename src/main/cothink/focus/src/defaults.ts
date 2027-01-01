/**
 * A small, representative set of guardian rules.
 *
 * A rule watches one dimension of attention, fires only when its threshold is
 * crossed and its cooldown has elapsed, and maps the overshoot to a level on
 * the intervention ladder. Rules are pure with respect to the event stream:
 * they report an evaluation and hold only their own firing counters.
 */

import { clamp, round } from "./types.js";

export interface FocusRuleContext {
  /** Primary metric for the dimension this rule watches. */
  readonly primary: number;
  /** Secondary metric, when available; zero or high values mean "busy". */
  readonly secondary: number;
  readonly minutesSinceLastFire: number;
  readonly inFocusBlock: boolean;
  readonly spoonsAvailable: number;
}

export interface FocusRuleEvaluation {
  readonly fired: boolean;
  readonly level: number;
  readonly score: number;
  readonly message: string;
  readonly suggestion: string;
}

export interface FocusRuleConfig {
  readonly id: string;
  readonly name: string;
  readonly premise: string;
  readonly threshold: number;
  readonly maxLevel: number;
  readonly cooldownMinutes: number;
}

const IDLE: FocusRuleEvaluation = {
  fired: false,
  level: 0,
  score: 0,
  message: "",
  suggestion: "",
};

export class FocusRule {
  readonly id: string;
  readonly name: string;
  readonly premise: string;
  readonly threshold: number;
  readonly maxLevel: number;
  readonly cooldownMinutes: number;
  private fires = 0;
  private lastFireAt = 0;

  constructor(config: FocusRuleConfig) {
    this.id = config.id;
    this.name = config.name;
    this.premise = config.premise;
    this.threshold = config.threshold;
    this.maxLevel = config.maxLevel;
    this.cooldownMinutes = config.cooldownMinutes;
  }

  evaluate(context: FocusRuleContext, now: number = Date.now()): FocusRuleEvaluation {
    const score = this.scoreFor(context);
    const cooled = this.lastFireAt === 0 || now - this.lastFireAt >= this.cooldownMinutes * 60_000;
    const energyAllows = context.spoonsAvailable >= 1;
    if (context.primary <= this.threshold || !cooled || !energyAllows) {
      return { ...IDLE, score };
    }

    this.fires++;
    this.lastFireAt = now;
    const level = this.levelFor(score, context);
    return {
      fired: true,
      level,
      score,
      message: this.messageFor(level, context),
      suggestion: this.suggestionFor(level),
    };
  }

  get fireCount(): number {
    return this.fires;
  }

  private scoreFor(context: FocusRuleContext): number {
    const raw = (context.primary - this.threshold) / Math.max(1, this.threshold);
    return round(clamp(raw, 0, 1), 3);
  }

  private levelFor(score: number, context: FocusRuleContext): number {
    let level = 2;
    if (score > 0.66) level = 4;
    else if (score > 0.33) level = 3;
    if (context.inFocusBlock) level = Math.max(2, level - 1);
    return Math.min(level, this.maxLevel);
  }

  private messageFor(level: number, context: FocusRuleContext): string {
    const metric = Math.round(context.primary * 10) / 10;
    if (level >= 4) {
      return `${this.name} crossed its line (${metric} versus ${this.threshold}). Time for a guardrail.`;
    }
    if (level === 3) {
      return `${this.name} is elevated (${metric}). Want a hand with this?`;
    }
    return `Small note: ${this.premise.toLowerCase()}.`;
  }

  private suggestionFor(level: number): string {
    switch (level) {
      case 4:
        return "start_guardrail_block:25";
      case 3:
        return "park_distractions";
      default:
        return "acknowledge";
    }
  }
}

export const DEFAULT_FOCUS_RULES: readonly FocusRule[] = [
  new FocusRule({
    id: "switch-storm-watch",
    name: "Switch Storm Watch",
    premise: "rapid context switches are eating the hour",
    threshold: 8,
    maxLevel: 4,
    cooldownMinutes: 20,
  }),
  new FocusRule({
    id: "starving-goal-alert",
    name: "Starving Goal Alert",
    premise: "a goal is getting none of the attention it deserves",
    threshold: 6,
    maxLevel: 3,
    cooldownMinutes: 30,
  }),
  new FocusRule({
    id: "single-tasking-nudge",
    name: "Single-Tasking Nudge",
    premise: "parallel tabs, parallel tasks, zero depth",
    threshold: 11,
    maxLevel: 4,
    cooldownMinutes: 28,
  }),
];
