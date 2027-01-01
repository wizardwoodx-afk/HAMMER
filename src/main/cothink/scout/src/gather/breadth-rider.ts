/** Display name. */
export const breadthRiderName: string = "Breadth Rider";
/** What this gather module does. */
export const breadthRiderPurpose: string = "Expands one query into adjacent phrasings when the first returns thin.";
/** How it works, in prose. */
export const breadthRiderMethod: string = "Thin results trigger two adjacent phrasings, capped per round.";
/** How it typically mis-fires, in prose. */
export const breadthRiderFailureMode: string = "Adjacent phrasings drift the question; each expansion cites the query it came from.";
/** Operator note. */
export const breadthRiderNote: string = "Thin results are a question in disguise; try saying it another way.";
export const breadthRiderSpec = {
  id: "breadth-rider",
  name: "Breadth Rider",
  purpose: "Expands one query into adjacent phrasings when the first returns thin.",
} as const;

export interface BreadthRiderInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface BreadthRiderReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function breadthRiderRun(input: BreadthRiderInput, at: number): BreadthRiderReport {
  const lines: string[] = [];
  lines.push(breadthRiderName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + breadthRiderMethod);
  return { moduleId: "breadth-rider", lines, at };
}

export function breadthRiderDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "breadth-rider", purpose: "Expands one query into adjacent phrasings when the first returns thin.", ready: true };
}
