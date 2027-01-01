import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const scopeTriangleName: string = "Scope Triangle";
/** What this forecast module does. */
export const scopeTrianglePurpose: string = "Shows the deadline/quality/scope triangle so pace conversations trade visibly.";
/** How it works, in prose. */
export const scopeTriangleMethod: string = "Trade table: cut scope, move date, or lower bar; the module prices each.";
/** How it typically mis-fires, in prose. */
export const scopeTriangleFailureMode: string = "Trades get made implicitly under pressure; the module forces the choice into the open.";
/** Operator note. */
export const scopeTriangleNote: string = "Every deadline negotiation is a trade; make the trades nameable.";
export const scopeTriangleSpec = {
  id: "scope-triangle",
  name: "Scope Triangle",
  purpose: "Shows the deadline/quality/scope triangle so pace conversations trade visibly.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function scopeTriangleRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + scopeTriangleMethod);
  return { moduleId: "scope-triangle", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function scopeTriangleDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "scope-triangle", purpose: "Shows the deadline/quality/scope triangle so pace conversations trade visibly.", ready: true };
}
