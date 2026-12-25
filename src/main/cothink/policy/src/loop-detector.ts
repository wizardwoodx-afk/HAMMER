/**
 * Loop detection (blueprint §14.5): stop after repeated equivalent failed
 * proposals. Different wording does not make an identical failed operation a
 * new strategy — fingerprints are canonical, not textual.
 */

import { actionFingerprint } from "@co-think/contracts";

export const LOOP_THRESHOLD = 3;
export const LOOP_WINDOW = 12;

export interface LoopRecord {
  readonly fingerprint: string;
  readonly toolId: string;
  readonly targetIds: readonly string[];
  readonly argumentDigest: string;
  readonly errorClass: string;
  readonly occurrences: number;
  readonly lastSeenAt: string;
}

export interface LoopCheckResult {
  readonly occurrences: number;
  readonly shouldStop: boolean;
  readonly threshold: number;
}

export class LoopDetector {
  private readonly history: { fingerprint: string; record: LoopRecord }[] = [];
  private readonly byFingerprint = new Map<string, LoopRecord>();

  record(input: {
    toolId: string;
    targetIds: readonly string[];
    argumentDigest: string;
    errorClass: string;
    seenAt: string;
  }): LoopCheckResult {
    const fingerprint = actionFingerprint({
      toolId: input.toolId,
      targetIds: input.targetIds,
      argumentDigest: input.argumentDigest,
      errorClass: input.errorClass,
    });
    const existing = this.byFingerprint.get(fingerprint);
    const record: LoopRecord = existing
      ? { ...existing, occurrences: existing.occurrences + 1, lastSeenAt: input.seenAt }
      : {
          fingerprint,
          toolId: input.toolId,
          targetIds: [...input.targetIds],
          argumentDigest: input.argumentDigest,
          errorClass: input.errorClass,
          occurrences: 1,
          lastSeenAt: input.seenAt,
        };
    this.byFingerprint.set(fingerprint, record);
    this.history.push({ fingerprint, record });
    if (this.history.length > LOOP_WINDOW) {
      const dropped = this.history.shift();
      if (dropped !== undefined) {
        this.decrement(dropped.fingerprint);
      }
    }
    return {
      occurrences: record.occurrences,
      shouldStop: record.occurrences >= LOOP_THRESHOLD,
      threshold: LOOP_THRESHOLD,
    };
  }

  private decrement(fingerprint: string): void {
    const record = this.byFingerprint.get(fingerprint);
    if (record === undefined) {
      return;
    }
    if (record.occurrences <= 1) {
      this.byFingerprint.delete(fingerprint);
      return;
    }
    this.byFingerprint.set(fingerprint, { ...record, occurrences: record.occurrences - 1 });
  }

  /** Most repeated fingerprint currently within the window. */
  worst(): LoopRecord | null {
    let worst: LoopRecord | null = null;
    for (const record of this.byFingerprint.values()) {
      if (worst === null || record.occurrences > worst.occurrences) {
        worst = record;
      }
    }
    return worst;
  }

  reset(): void {
    this.history.length = 0;
    this.byFingerprint.clear();
  }
}

/** Classify an error code into a stable class for fingerprinting. */
export function errorClassOf(code: string): string {
  if (code.startsWith("policy/")) {
    return "policy";
  }
  if (code.startsWith("provider/")) {
    return code === "provider/overloaded" || code === "provider/context-too-large" ? code : "provider";
  }
  if (code.startsWith("tool/")) {
    return code === "tool/target-changed" ? code : "tool";
  }
  if (code.startsWith("storage/")) {
    return "storage";
  }
  return "other";
}
