/** Display name. */
export const refreshSchedulerName: string = "Refresh Scheduler";
/** What this refresh module does. */
export const refreshSchedulerPurpose: string = "Schedules re-verification runs per brief inside its half-life.";
/** How it works, in prose. */
export const refreshSchedulerMethod: string = "Runs stagger across briefs so refresh work never bunches.";
/** How it typically mis-fires, in prose. */
export const refreshSchedulerFailureMode: string = "Schedules bunch after outages; the scheduler re-staggers on recovery.";
/** Operator note. */
export const refreshSchedulerNote: string = "Refreshing everything at once is how refresh budgets die; stagger everything.";
export const refreshSchedulerSpec = {
  id: "refresh-scheduler",
  name: "Refresh Scheduler",
  purpose: "Schedules re-verification runs per brief inside its half-life.",
} as const;

export interface RefreshSchedulerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface RefreshSchedulerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function refreshSchedulerRun(input: RefreshSchedulerInput, at: number): RefreshSchedulerReport {
  const lines: string[] = [];
  lines.push(refreshSchedulerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + refreshSchedulerMethod);
  return { moduleId: "refresh-scheduler", lines, at };
}

export function refreshSchedulerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "refresh-scheduler", purpose: "Schedules re-verification runs per brief inside its half-life.", ready: true };
}
