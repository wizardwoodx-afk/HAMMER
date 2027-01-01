/** Display name. */
export const entityTaggerName: string = "Entity Tagger";
/** What this extract module does. */
export const entityTaggerPurpose: string = "Tags people, orgs, products, and places into a per-brief entity table.";
/** How it works, in prose. */
export const entityTaggerMethod: string = "Entity resolution within the brief only; no global identity claims.";
/** How it typically mis-fires, in prose. */
export const entityTaggerFailureMode: string = "Same-name entities collide; the tagger disambiguates by context sentences.";
/** Operator note. */
export const entityTaggerNote: string = "Entities are the index of the brief; tag them consistently or the brief fragments.";
export const entityTaggerSpec = {
  id: "entity-tagger",
  name: "Entity Tagger",
  purpose: "Tags people, orgs, products, and places into a per-brief entity table.",
} as const;

export interface EntityTaggerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface EntityTaggerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function entityTaggerRun(input: EntityTaggerInput, at: number): EntityTaggerReport {
  const lines: string[] = [];
  lines.push(entityTaggerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + entityTaggerMethod);
  return { moduleId: "entity-tagger", lines, at };
}

export function entityTaggerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "entity-tagger", purpose: "Tags people, orgs, products, and places into a per-brief entity table.", ready: true };
}
