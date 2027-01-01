/** Display name. */
export const refreshReportName: string = "Refresh Report Composer";
/** What this refresh module does. */
export const refreshReportPurpose: string = "Composes the per-refresh report: what changed, what held, what is new.";
/** How it works, in prose. */
export const refreshReportMethod: string = "Report renders in three lines per brief, plus the changed-claims list.";
/** How it typically mis-fires, in prose. */
export const refreshReportFailureMode: string = "Reports vanish into logs; the composer routes them to the digest.";
/** Operator note. */
export const refreshReportNote: string = "A refresh nobody reads might as well not have run; route the report.";
export const refreshReportSpec = {
  id: "refresh-report",
  name: "Refresh Report Composer",
  purpose: "Composes the per-refresh report: what changed, what held, what is new.",
} as const;

export interface RefreshReportInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface RefreshReportReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function refreshReportRun(input: RefreshReportInput, at: number): RefreshReportReport {
  const lines: string[] = [];
  lines.push(refreshReportName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + refreshReportMethod);
  return { moduleId: "refresh-report", lines, at };
}

export function refreshReportDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "refresh-report", purpose: "Composes the per-refresh report: what changed, what held, what is new.", ready: true };
}
