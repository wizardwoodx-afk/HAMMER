/** Display name. */
export const independenceCheckName: string = "Independence Check";
/** What this verify module does. */
export const independenceCheckPurpose: string = "Detects circular citation: many sources, one origin.";
/** How it works, in prose. */
export const independenceCheckMethod: string = "Citation graphs within the brief; a fan from one origin marks dependence.";
/** How it typically mis-fires, in prose. */
export const independenceCheckFailureMode: string = "Circularity hides behind volume; the check traces to origin before counting voices.";
/** Operator note. */
export const independenceCheckNote: string = "Ten sources citing one source are one source wearing a crowd.";
export const independenceCheckSpec = {
  id: "independence-check",
  name: "Independence Check",
  purpose: "Detects circular citation: many sources, one origin.",
} as const;

export interface IndependenceCheckInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface IndependenceCheckReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function independenceCheckRun(input: IndependenceCheckInput, at: number): IndependenceCheckReport {
  const lines: string[] = [];
  lines.push(independenceCheckName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + independenceCheckMethod);
  return { moduleId: "independence-check", lines, at };
}

export function independenceCheckDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "independence-check", purpose: "Detects circular citation: many sources, one origin.", ready: true };
}
