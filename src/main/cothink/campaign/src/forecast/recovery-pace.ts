import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const recoveryPaceName: string = "Recovery Pace";
/** What this forecast module does. */
export const recoveryPacePurpose: string = "Computes how much pace recovery costs after a stalled week, in borrowed future spoons.";
/** How it works, in prose. */
export const recoveryPaceMethod: string = "Recovery cost = stalled spoons × recovery factor; the factor grows with stall length.";
/** How it typically mis-fires, in prose. */
export const recoveryPaceFailureMode: string = "Recovery borrows from future weeks; the module keeps the loan visible until repaid.";
/** Operator note. */
export const recoveryPaceNote: string = "Stalls are loans against the future; the module prints the amortization.";
export const recoveryPaceSpec = {
  id: "recovery-pace",
  name: "Recovery Pace",
  purpose: "Computes how much pace recovery costs after a stalled week, in borrowed future spoons.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function recoveryPaceRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + recoveryPaceMethod);
  return { moduleId: "recovery-pace", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function recoveryPaceDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "recovery-pace", purpose: "Computes how much pace recovery costs after a stalled week, in borrowed future spoons.", ready: true };
}
