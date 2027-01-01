/**
 * SelfImpulse OS — memory/conflicts
 *
 * The anti-silent-overwrite rule: when a proposed memory is near-identical
 * (same type, same compartment, embedding cosine above the threshold) to a
 * live record, the service refuses to just write a second copy or quietly
 * replace the old one. It returns `status: "conflict"` with the existing
 * record, and the UI asks the user ONE content-blind question before
 * anything is overwritten.
 */

import type { MemoryRecord } from "@/main/os/schemas/shared";

/**
 * Cosine similarity above which two same-type/same-compartment embeddings
 * count as the same memory. Strictly greater than — the boundary itself
 * still counts as "different enough" to keep both.
 */
export const CONFLICT_SIMILARITY = 0.92;

/**
 * The question the user is asked when a write conflicts with an existing
 * memory — CONTENT-BLIND by construction: it names ids, types, dates and
 * confidences only, never content, summaries or compartments (a client id
 * is fine, but the sentence must stay safe to screenshot). `old` is the live
 * record, `nu` the prospective one; both are already-stamped MemoryRecords.
 */
export function conflictQuestion(old: MemoryRecord, nu: MemoryRecord): string {
  const oldDay = old.createdAt.slice(0, 10);
  return [
    `Two very similar ${old.type} memories exist in the ${old.space} space.`,
    `Existing memory ${old.id} (kept since ${oldDay}, confidence ${old.confidence.toFixed(2)})`,
    `looks almost the same as the proposed memory ${nu.id} (confidence ${nu.confidence.toFixed(2)}).`,
    "Keep both, replace the existing one with the new version, or discard the new version?",
  ].join(" ");
}
