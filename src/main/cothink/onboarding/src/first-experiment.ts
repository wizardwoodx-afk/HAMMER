import { clamp, round } from '../../kernel/src/foundation.js';

/** Flow configuration. */
export const firstExperimentFlowMeta = {
  key: 'first-experiment',
  title: "The First Experiment",
  moment: "after a repeated failure",
  teaches: "how the engine proposes its own changes",
  /** Panel count in the flow. */
  panels: 3,
  /** Maximum seconds the flow may take. */
  maxSeconds: 84,
} as const;

/** One panel of the flow. */
export interface FirstExperimentPanel {
  readonly index: number;
  readonly headline: string;
  readonly body: string;
  /** The single action the panel asks for, if any. */
  readonly action: string | null;
}

/** The flow's completion state. */
export interface FirstExperimentCompletion {
  readonly flow: string;
  readonly completedAt: number;
  readonly skipped: boolean;
  /** Confidence the user understood the panel content. */
  readonly comprehension: number;
}

/**
 * FirstExperimentFlow — The First Experiment
 *
 * Onboarding flows teach one thing at a time at the right moment. A flow
 * that cannot finish inside its time budget defers, never rushes.
 */
export class FirstExperimentFlow {
  readonly meta = firstExperimentFlowMeta;
  private currentPanel = 0;
  private completions = 0;

  /** The panels of this flow. */
  panels(): readonly FirstExperimentPanel[] {
    return [
      { index: 0, headline: this.headlineFor(0), body: this.bodyFor(0), action: this.actionFor(0) },
      { index: 1, headline: this.headlineFor(1), body: this.bodyFor(1), action: this.actionFor(1) },
      { index: 2, headline: this.headlineFor(2), body: this.bodyFor(2), action: this.actionFor(2) },
    ];
  }

  /** Advance to the next panel; returns the new index or null when done. */
  advance(): number | null {
    if (this.currentPanel >= this.panels().length - 1) return null;
    this.currentPanel++;
    return this.currentPanel;
  }

  /** Complete the flow. */
  complete(skipped = false, now = Date.now()): FirstExperimentCompletion {
    this.completions++;
    this.currentPanel = 0;
    return {
      flow: this.meta.key,
      completedAt: now,
      skipped,
      comprehension: round(clamp(1 - (skipped ? 0.4 : 0), 0, 1), 2),
    };
  }

  /** Panel copy generation. */
  private headlineFor(index: number): string {
    const headlines = [
      this.meta.title,
      'How it works',
      'Your control',
    ];
    return headlines[index] ?? this.meta.title;
  }

  /** Body copy generation. */
  private bodyFor(index: number): string {
    if (index === 0) return 'At the right moment — ' + this.meta.moment + ' — this flow teaches: ' + this.meta.teaches + '.';
    if (index === 1) return 'The engine does this locally. Nothing in this flow sends data anywhere.';
    return 'You can redo this flow any time from Settings, and decline anything it offers.';
  }

  /** Action generation. */
  private actionFor(index: number): string | null {
    if (index === 0) return null;
    if (index === 1) return 'try_it';
    return 'done';
  }

  /** Completion telemetry. */
  stats(): { completions: number } {
    return { completions: this.completions };
  }
}
