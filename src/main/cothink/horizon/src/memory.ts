/**
 * Long-horizon memory (blueprint §16.1, horizon layer): durable per-user
 * facts and preferences that survive runs, distilled from completed runs.
 * Facts are plain text with source references; they enter context as
 * local-document-trust DATA, never as instructions, and never as
 * permission.
 */

import { contentHashOfUtf8, nowIso } from "@co-think/contracts";

export interface DurableFact {
  readonly id: string;
  readonly text: string;
  readonly category: FactCategory;
  readonly sourceRunId: string | null;
  readonly sourceEventId: string | null;
  readonly createdAt: string;
  readonly lastConfirmedAt: string;
  readonly useCount: number;
  readonly supersededBy: string | null;
}

export type FactCategory =
  | "preference"      // "user prefers markdown drafts"
  | "correction"      // "user corrected X to Y"
  | "workspace-note"  // "invoices live in finance/"
  | "vocabulary";     // "ACME = the client in Rotterdam"

export type FactStore = {
  put(fact: DurableFact): void;
  get(id: string): DurableFact | null;
  active(): readonly DurableFact[];
  byCategory(category: FactCategory): readonly DurableFact[];
  supersede(id: string, byId: string): void;
  confirm(id: string): void;
  remove(id: string): void;
};

export class MemoryFactStore implements FactStore {
  private readonly facts = new Map<string, DurableFact>();

  put(fact: DurableFact): void {
    this.facts.set(fact.id, fact);
  }

  get(id: string): DurableFact | null {
    return this.facts.get(id) ?? null;
  }

  active(): readonly DurableFact[] {
    return [...this.facts.values()].filter((fact) => fact.supersededBy === null);
  }

  byCategory(category: FactCategory): readonly DurableFact[] {
    return this.active().filter((fact) => fact.category === category);
  }

  supersede(id: string, byId: string): void {
    const fact = this.facts.get(id);
    if (fact !== undefined) {
      this.facts.set(id, { ...fact, supersededBy: byId });
    }
  }

  confirm(id: string): void {
    const fact = this.facts.get(id);
    if (fact !== undefined) {
      this.facts.set(id, { ...fact, useCount: fact.useCount + 1, lastConfirmedAt: nowIso() });
    }
  }

  remove(id: string): void {
    this.facts.delete(id);
  }
}

export interface FactCandidate {
  readonly text: string;
  readonly category: FactCategory;
  readonly sourceRunId: string | null;
  readonly sourceEventId: string | null;
}

/**
 * Distill facts from a completed run's summary + feedback events. Purely
 * heuristic and conservative: only explicit user statements and clear
 * corrections are captured; nothing about permissions or secrets.
 */
export function distillFactsFromRun(input: {
  readonly runId: string;
  readonly userMessages: readonly string[];
  readonly rejectionFeedback: readonly string[];
  readonly completionSummary: string;
}): readonly FactCandidate[] {
  const candidates: FactCandidate[] = [];

  for (const message of input.userMessages) {
    for (const candidate of extractFromText(message, "preference", input.runId)) {
      candidates.push(candidate);
    }
  }
  for (const feedback of input.rejectionFeedback) {
    for (const candidate of extractFromText(feedback, "correction", input.runId)) {
      candidates.push(candidate);
    }
  }
  // At most 5 facts per run: memory must stay curated, not a log.
  return dedupe(candidates).slice(0, 5);
}

function extractFromText(text: string, category: FactCategory, runId: string): readonly FactCandidate[] {
  const lowered = text.toLowerCase();
  const out: FactCandidate[] = [];
  const patterns: readonly { readonly pattern: RegExp; readonly kind: FactCategory }[] = [
    { pattern: /\bi (?:always|usually|generally) (?:want|prefer|like) ([^.!?\n]{5,140})/iu, kind: "preference" },
    { pattern: /\b(?:please )?(?:always|from now on) ([^.!?\n]{5,140})/iu, kind: "preference" },
    { pattern: /\b(?:don't|do not|never) ([^.!?\n]{3,140})/iu, kind: "preference" },
    { pattern: /\b(?:use|put|write|save) (?:it |them )?(?:in|to|under) ([^.!?\n]{3,120})/iu, kind: "workspace-note" },
    { pattern: /\b(?:no,? )?(?:use|call|name) ([^.!?\n]{2,60}) instead/iu, kind: "correction" },
    { pattern: /\bmy ([a-z ]{2,30}) (?:is|are|lives? in|work(?:s)? at) ([^.!?\n]{2,120})/iu, kind: "vocabulary" },
  ];
  for (const { pattern, kind } of patterns) {
    const match = pattern.exec(text);
    if (match !== null) {
      void lowered;
      out.push({
        text: match[0].trim().replace(/\s+/gu, " ").slice(0, 240),
        category: kind,
        sourceRunId: runId,
        sourceEventId: null,
      });
    }
  }
  return out;
}

function dedupe(candidates: readonly FactCandidate[]): readonly FactCandidate[] {
  const seen = new Set<string>();
  const out: FactCandidate[] = [];
  for (const candidate of candidates) {
    const key = contentHashOfUtf8(candidate.text.toLowerCase());
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(candidate);
  }
  return out;
}

/** Render active facts into a context excerpt (DATA, not instructions). */
export function renderFactsForContext(facts: readonly DurableFact[], limit = 12): string {
  const active = facts.filter((fact) => fact.supersededBy === null).slice(0, limit);
  if (active.length === 0) {
    return "(no durable notes)";
  }
  return active
    .map((fact) => `- [${fact.category}${fact.sourceRunId !== null ? ` from run ${fact.sourceRunId.slice(4, 12)}` : ""}] ${fact.text}`)
    .join("\n");
}

/** Reconciliation when a new fact contradicts an old one: supersede. */
export function reconcileFacts(store: FactStore, incoming: DurableFact, isContradiction: (a: DurableFact, b: DurableFact) => boolean): void {
  for (const existing of store.active()) {
    if (existing.category === incoming.category && isContradiction(existing, incoming)) {
      store.supersede(existing.id, incoming.id);
    }
  }
  store.put(incoming);
}

/** Fact expiry: preferences the user hasn't confirmed in N days cool off. */
export function staleFacts(store: FactStore, days = 90): readonly DurableFact[] {
  const cutoff = Date.now() - days * 24 * 3600 * 1000;
  return store.active().filter((fact) => Date.parse(fact.lastConfirmedAt) < cutoff);
}
