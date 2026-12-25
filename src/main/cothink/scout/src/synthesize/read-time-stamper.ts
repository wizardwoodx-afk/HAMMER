/** Display name. */
export const readTimeStamperName: string = "Read Time Stamper";
/** What this synthesize module does. */
export const readTimeStamperPurpose: string = "Stamps the brief with composed-at, coverage, and next-refresh date.";
/** How it works, in prose. */
export const readTimeStamperMethod: string = "Stamps render at the top; refresh dates come from the refresh desk.";
/** How it typically mis-fires, in prose. */
export const readTimeStamperFailureMode: string = "Stamps rot silently; the stamper binds them to the refresh schedule.";
/** Operator note. */
export const readTimeStamperNote: string = "A brief without a date is a rumor with formatting; stamp everything.";
export const readTimeStamperSpec = {
  id: "read-time-stamper",
  name: "Read Time Stamper",
  purpose: "Stamps the brief with composed-at, coverage, and next-refresh date.",
} as const;

export interface ReadTimeStamperInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ReadTimeStamperReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function readTimeStamperRun(input: ReadTimeStamperInput, at: number): ReadTimeStamperReport {
  const lines: string[] = [];
  lines.push(readTimeStamperName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + readTimeStamperMethod);
  return { moduleId: "read-time-stamper", lines, at };
}

export function readTimeStamperDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "read-time-stamper", purpose: "Stamps the brief with composed-at, coverage, and next-refresh date.", ready: true };
}
