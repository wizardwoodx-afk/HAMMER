/** Display name. */
export const traceBuilderName: string = "Trace Builder";
/** What this extract module does. */
export const traceBuilderPurpose: string = "Builds the extraction trace: which extractor produced which record from which span.";
/** How it works, in prose. */
export const traceBuilderMethod: string = "Every extracted record carries extractor id, span, and content hash.";
/** How it typically mis-fires, in prose. */
export const traceBuilderFailureMode: string = "Traces feel bureaucratic; they are what makes extraction auditable.";
/** Operator note. */
export const traceBuilderNote: string = "Extraction without a trace is a black box; the trace is the window.";
export const traceBuilderSpec = {
  id: "trace-builder",
  name: "Trace Builder",
  purpose: "Builds the extraction trace: which extractor produced which record from which span.",
} as const;

export interface TraceBuilderInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface TraceBuilderReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function traceBuilderRun(input: TraceBuilderInput, at: number): TraceBuilderReport {
  const lines: string[] = [];
  lines.push(traceBuilderName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + traceBuilderMethod);
  return { moduleId: "trace-builder", lines, at };
}

export function traceBuilderDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "trace-builder", purpose: "Builds the extraction trace: which extractor produced which record from which span.", ready: true };
}
