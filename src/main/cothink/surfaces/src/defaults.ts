/**
 * A small representative set of surface kinds.
 *
 * Each kind declares the confidence prior for every source class, a freshness
 * half-life, a default merge strategy, and how disagreements are handled.
 * Hosts can register more kinds; these three cover facts, unfinished business,
 * and decisions.
 */

import { confidence, freshness } from "./types.js";
import type { SurfaceKindSchema, SurfaceKindValue, SurfaceWrite } from "./types.js";

/** Something stated as true about the world, the user, or their context. */
export const FactKind: SurfaceKindSchema = {
  kind: "fact",
  name: "Fact",
  domain: "general",
  description: "Something stated as true about the world, the user, or their context.",
  fields: [
    { name: "subject", type: "string", required: true, description: "What the fact is about." },
    { name: "statement", type: "string", required: true, description: "The fact itself, one sentence." },
    { name: "verifiedBy", type: "string", required: false, description: "How it was checked, if it was." },
  ],
  priors: {
    "user-said": 0.9,
    document: 0.8,
    calendar: 0.3,
    message: 0.8,
    capture: 0.75,
    inference: 0.45,
  },
  halfLifeDays: 120,
  seasonRule: "Facts about a season expire with the season; durable facts last longer.",
  mergeDefault: "confidence-wins",
  contradictionPolicy: "confidence-wins",
  seeds: [
    { kind: "fact", statement: "The department deadline for committee sign-off is the first Friday of March", source: "document", at: 86_400_000, payload: { subject: "thesis process" }, domain: "general" },
    { kind: "fact", statement: "Landlord requires 60 days notice before moving out", source: "document", at: 259_200_000, payload: { subject: "housing", verifiedBy: "lease page 4" }, domain: "general" },
  ] as readonly SurfaceWrite[],
};

/** Something started and not yet closed; the ledger of unfinished business. */
export const OpenLoopKind: SurfaceKindSchema = {
  kind: "open-loop",
  name: "Open Loop",
  domain: "general",
  description: "Something started and not yet closed; the ledger of unfinished business.",
  fields: [
    { name: "openedBy", type: "string", required: true, description: "What opened the loop." },
    { name: "nextStep", type: "string", required: false, description: "The smallest closing move, if known." },
    { name: "blockedOn", type: "string", required: false, description: "What it waits on, if anything." },
  ],
  priors: {
    "user-said": 0.85,
    document: 0.6,
    calendar: 0.5,
    message: 0.8,
    capture: 0.65,
    inference: 0.4,
  },
  halfLifeDays: 30,
  seasonRule: "Open loops rot fast: an unattended loop older than a month is a decision, not a loop.",
  mergeDefault: "newest-wins",
  contradictionPolicy: "quarantine",
  seeds: [
    { kind: "open-loop", statement: "Waiting on the registrar to confirm the defense room", source: "user-said", at: 86_400_000, payload: { openedBy: "room request sent Tuesday", nextStep: "call if silent by Friday" }, domain: "general" },
    { kind: "open-loop", statement: "Reimbursement for the conference fee not filed yet", source: "capture", at: 172_800_000, payload: { openedBy: "receipt in wallet since the 12th", nextStep: "photograph the receipt" }, domain: "general" },
  ] as readonly SurfaceWrite[],
};

/** A choice the user made, with the option rejected and the reason on record. */
export const DecisionKind: SurfaceKindSchema = {
  kind: "decision",
  name: "Decision",
  domain: "general",
  description: "A choice the user made, with the option rejected and the reason on record.",
  fields: [
    { name: "chosen", type: "string", required: true, description: "What was decided." },
    { name: "rejected", type: "string", required: false, description: "The leading alternative that lost." },
    { name: "reason", type: "string", required: true, description: "Why, in the user's words." },
    { name: "reversible", type: "boolean", required: false, description: "Whether the user can walk it back cheaply." },
  ],
  priors: {
    "user-said": 0.95,
    document: 0.8,
    calendar: 0.4,
    message: 0.85,
    capture: 0.7,
    inference: 0.5,
  },
  halfLifeDays: 180,
  seasonRule: "Decisions age slowly; the reason matters longer than the date.",
  mergeDefault: "conservative-merge",
  contradictionPolicy: "ask-user",
  seeds: [
    { kind: "decision", statement: "Thesis defense date set for March 14", source: "user-said", at: 86_400_000, payload: { chosen: "March 14", rejected: "the April slot", reason: "advisor travels in April" }, domain: "general" },
    { kind: "decision", statement: "Weekly review moves to Sunday evenings", source: "message", at: 172_800_000, payload: { chosen: "Sunday evening", rejected: "Friday afternoon", reason: "Fridays were already slipping" }, domain: "general" },
  ] as readonly SurfaceWrite[],
};

/** The small built-in kind registry. */
export const SURFACE_KINDS: Readonly<Record<string, SurfaceKindSchema>> = {
  [FactKind.kind]: FactKind,
  [OpenLoopKind.kind]: OpenLoopKind,
  [DecisionKind.kind]: DecisionKind,
};

/** Alias used by hosts that register kinds at startup. */
export const KIND_REGISTRY = SURFACE_KINDS;

/** Look up one kind schema by key. */
export function kindByKey(key: string): SurfaceKindSchema | null {
  return SURFACE_KINDS[key] ?? null;
}

/** Keywords that route a write toward one of the built-in kinds. */
export const MATCH_HINTS: Readonly<Partial<Record<SurfaceKindValue, readonly string[]>>> = {
  fact: ["fact", "subject", "verifiedBy"],
  "open-loop": ["open-loop", "openedBy", "nextStep", "blockedOn", "waiting", "not filed"],
  decision: ["decision", "chosen", "rejected", "decided", "moves to"],
};

/** Guess the most likely kind from a statement's wording. */
export function guessKind(text: string): SurfaceKindValue | null {
  const lower = text.toLowerCase();
  let best: SurfaceKindValue | null = null;
  let bestHits = 0;
  for (const [kind, hints] of Object.entries(MATCH_HINTS)) {
    const hits = hints.filter((hint) => lower.includes(hint.toLowerCase())).length;
    if (hits > bestHits) {
      best = kind as SurfaceKindValue;
      bestHits = hits;
    }
  }
  return best;
}

/** The confidence and freshness a typical kind write receives. */
export function gradeKind(write: SurfaceWrite, now: number, schema: SurfaceKindSchema) {
  const prior = schema.priors[write.source] ?? 0.5;
  const ageDays = Math.max(0, (now - write.at) / 86_400_000);
  return {
    confidence: confidence(prior, `prior for ${write.source} on ${schema.kind}`),
    freshness: freshness(schema.halfLifeDays, ageDays, schema.seasonRule),
  };
}
