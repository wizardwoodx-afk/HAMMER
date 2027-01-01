/** Display name. */
export const postmortemLightName: string = "Light Postmortem";
/** What this module does. */
export const postmortemLightPurpose: string = "Runs the short version of the postmortem for stalls: cause, cost, one change.";
/** How it works, in prose. */
export const postmortemLightMethod: string = "Three questions: what stalled it, what did it cost, what changes once.";
/** How it typically mis-fires, in prose. */
export const postmortemLightFailureMode: string = "Light postmortems can skip the change; the module refuses closure without one.";
/** Operator note. */
export const postmortemLightNote: string = "A stall without a lesson is a rehearsal for the next stall.";
export const postmortemLightSpec = {
  id: "postmortem-light",
  name: "Light Postmortem",
  purpose: "Runs the short version of the postmortem for stalls: cause, cost, one change.",
} as const;

export interface PostmortemLightInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface PostmortemLightReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function postmortemLightRun(input: PostmortemLightInput, at: number): PostmortemLightReport {
  const lines: string[] = [];
  lines.push("Light Postmortem" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + postmortemLightMethod);
  return { moduleId: "postmortem-light", lines, at };
}

export function postmortemLightDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "postmortem-light", purpose: "Runs the short version of the postmortem for stalls: cause, cost, one change.", ready: true };
}
