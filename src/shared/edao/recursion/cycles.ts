/**
 * recursion/cycles.ts — Spawn-cycle detection for capability 4
 * (recursive agent spawning).
 *
 * The cycle detector answers one question: is one spawn ROOT seeing the
 * same mission over and over? Every realized spawn notes a signature —
 * `shortHash(templateId + instruction + context)` — into a per-root
 * ROLLING WINDOW capped at `threshold × 4` entries. When a signature's
 * in-window count crosses a MULTIPLE of the threshold (exactly at the
 * threshold, then at 2×, 3×, … while the loop keeps running), the
 * detector emits a `CycleDetectionRecord` and publishes
 * `recursion.cycle_detected` on the bus, carrying the evidence chain
 * (the last `threshold` signatures) and the agents involved — the
 * lifecycle/orchestrator planes decide what to terminate.
 *
 * The detector is deliberately OBSERVATIONAL: it never denies a spawn
 * by itself (the recursion guard owns denials, including the
 * time-windowed `duplicate_signature` check). Rolling windows make the
 * detector self-healing — a burst of identical spawns ages out, and a
 * stopped loop stops alarming. Beyond the core detection it exposes
 * window inspection (counts, modal signature, modal ratio, pressure),
 * time-scoped recounting (`recentCountsOf`), fleet-wide heat ranking
 * (`hottestRoots`, `crossRootDuplicates`), pre-note prediction
 * (`wouldDetect`) and snapshot/restore of window state. Everything is
 * deterministic per note sequence: same notes ⇒ same signatures,
 * counts and record ids.
 */

import type { CycleDetectionRecord, Iso8601, PrefixedId } from '../types';
import type { EventBusService, SwarmClock } from '../types';
import { EdaoError } from '../types';
import { newId, nextSeq, shortHash, stableStringify, truncate } from '../core';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Detector dependencies. */
export interface CycleDetectorDeps {
  /** The platform clock — detection records carry `detectedAt`. */
  readonly clock: SwarmClock;
  /** The bus — `recursion.cycle_detected` is published per detection. */
  readonly bus: EventBusService;
  /** Signatures per root before a cycle is declared (≥ 2). */
  readonly threshold: number;
}

/** One noted spawn inside a root's rolling window. */
export interface NotedSignature {
  /** The mission signature (`signatureFor` output). */
  readonly signature: string;
  /** Sim-clock milliseconds at note time. */
  readonly atMs: number;
  /** Agents involved in the spawn that produced this entry. */
  readonly involved: readonly PrefixedId[];
}

/** Payload published with `recursion.cycle_detected`. */
export interface CycleDetectedPayload {
  readonly recordId: PrefixedId;
  readonly rootId: PrefixedId;
  readonly threshold: number;
  readonly signatures: readonly string[];
  readonly terminatedAgentIds: readonly PrefixedId[];
  readonly detectedAt: Iso8601;
}

/** One root's rolling-window inspection. */
export interface WindowInspection {
  /** The root this window belongs to. */
  readonly rootId: PrefixedId;
  /** Signatures in arrival order (oldest first). */
  readonly signatures: readonly string[];
  /** Current cap for this window (`threshold × 4`). */
  readonly capacity: number;
  /** Signature → in-window count. */
  readonly counts: Readonly<Record<string, number>>;
  /** The most frequent signature and its count (null when empty). */
  readonly modal: { readonly signature: string; readonly count: number } | null;
  /** Modal count ÷ window size (0 when empty; 1 = all identical). */
  readonly modalRatio: number;
  /** How close the modal signature is to the next detection crossing (0..1). */
  readonly pressure: number;
}

/** Fleet-wide "spawn heat" ranking entry. */
export interface RootHeat {
  readonly rootId: PrefixedId;
  readonly modalRatio: number;
  readonly windowSize: number;
  readonly detections: number;
}

/** A signature seen in more than one root (fleet-wide loop pattern). */
export interface CrossRootDuplicate {
  readonly signature: string;
  readonly rootIds: readonly PrefixedId[];
}

/** Aggregate detector counters. */
export interface CycleDetectorStats {
  /** Distinct roots currently tracked. */
  readonly roots: number;
  /** Total signatures noted (lifetime, including evicted ones). */
  readonly totalNotes: number;
  /** Detections emitted (lifetime). */
  readonly detections: number;
  /** The configured threshold. */
  readonly threshold: number;
}

/** Time-shape statistics of one root's window. */
export interface WindowStatistics {
  readonly rootId: PrefixedId;
  /** Entries currently in the window. */
  readonly size: number;
  /** Distinct signatures in the window. */
  readonly distinct: number;
  /** Age of the oldest entry in sim-ms (null when empty). */
  readonly oldestAgeMs: number | null;
  /** Age of the newest entry in sim-ms (null when empty). */
  readonly newestAgeMs: number | null;
  /** Sim-ms span between oldest and newest entries (null when < 2 entries). */
  readonly spanMs: number | null;
}

/** Whole-detector persistence payload (per-root windows). */
export interface CycleDetectorSnapshot {
  readonly threshold: number;
  readonly roots: readonly {
    readonly rootId: PrefixedId;
    readonly entries: readonly NotedSignature[];
  }[];
}

// ---------------------------------------------------------------------------
// The cycle detector
// ---------------------------------------------------------------------------

/**
 * The spawn-cycle detector: per-root rolling signature windows with
 * threshold-crossing detection, bus events and inspection metrics.
 */
export class CycleDetector {
  private readonly clock: SwarmClock;
  private readonly bus: EventBusService;
  private threshold: number;

  /** Per-root rolling windows of noted signatures (oldest first). */
  private readonly windows = new Map<PrefixedId, NotedSignature[]>();
  /** Detection records, oldest first. */
  private readonly records: CycleDetectionRecord[] = [];
  private totalNotes = 0;

  /** Construct with clock, bus and a validated threshold (≥ 2). */
  constructor(deps: CycleDetectorDeps) {
    this.clock = deps.clock;
    this.bus = deps.bus;
    if (!Number.isInteger(deps.threshold) || deps.threshold < 2) {
      throw new EdaoError('EDAO_INVALID', `cycle signature threshold must be an integer ≥ 2 (got ${JSON.stringify(deps.threshold)})`, {
        threshold: deps.threshold,
      });
    }
    this.threshold = deps.threshold;
  }

  // -------------------------------------------------------------------------
  // Signatures
  // -------------------------------------------------------------------------

  /**
   * The spawn signature of a mission: `shortHash` over the template id,
   * the instruction and the stable-stringified context, joined with the
   * ␟ (unit separator) so no concatenation ambiguity is possible.
   * Identical missions always produce identical signatures; any
   * difference in template, instruction or context changes the digest.
   */
  signatureFor(templateId: string, instruction: string, context: Readonly<Record<string, string>>): string {
    return shortHash(`${templateId}\u241f${instruction}\u241f${stableStringify(context)}`);
  }

  // -------------------------------------------------------------------------
  // Noting + detection
  // -------------------------------------------------------------------------

  /**
   * Note one realized spawn for a root. Appends the signature to the
   * root's rolling window (evicting the oldest past the cap), then
   * checks whether the signature's in-window count crossed a multiple
   * of the threshold. Each crossing emits a `CycleDetectionRecord`
   * (evidence = the last `threshold` window entries, involved agents =
   * the agents of those entries) and publishes
   * `recursion.cycle_detected`. Returns the record, or null when no
   * crossing happened.
   */
  note(rootId: string, signature: string, involvedAgents?: readonly PrefixedId[]): CycleDetectionRecord | null {
    if (rootId.trim().length === 0) {
      throw new EdaoError('EDAO_INVALID', 'cycle detection requires a non-empty rootId', { rootId });
    }
    if (signature.trim().length === 0) {
      throw new EdaoError('EDAO_INVALID', 'cycle detection requires a non-empty signature', { signature });
    }
    const window = this.windows.get(rootId) ?? [];
    window.push({ signature, atMs: this.clock.rawMs(), involved: [...(involvedAgents ?? [])] });
    const cap = this.windowCapacity();
    while (window.length > cap) window.shift();
    this.windows.set(rootId, window);
    this.totalNotes += 1;

    const count = window.filter((entry) => entry.signature === signature).length;
    if (count === 0 || count % this.threshold !== 0) return null;

    const evidenceEntries = window.slice(-this.threshold);
    const terminated: PrefixedId[] = [];
    for (const entry of evidenceEntries) {
      for (const agentId of entry.involved) {
        if (!terminated.includes(agentId)) terminated.push(agentId);
      }
    }
    const record: CycleDetectionRecord = {
      recordId: newId('alert', nextSeq()),
      rootId,
      signatures: evidenceEntries.map((entry) => entry.signature),
      threshold: this.threshold,
      detectedAt: this.clock.now(),
      terminatedAgentIds: terminated,
    };
    this.records.push(record);

    const payload: CycleDetectedPayload = {
      recordId: record.recordId,
      rootId,
      threshold: this.threshold,
      signatures: record.signatures,
      terminatedAgentIds: terminated,
      detectedAt: record.detectedAt,
    };
    this.bus.publish('recursion.cycle_detected', payload);
    return record;
  }

  /** Note many spawns for one root in arrival order (restores, replays). */
  noteBatch(rootId: string, signatures: readonly string[], involvedAgents?: readonly PrefixedId[]): readonly CycleDetectionRecord[] {
    const detections: CycleDetectionRecord[] = [];
    for (const signature of signatures) {
      const record = this.note(rootId, signature, involvedAgents);
      if (record !== null) detections.push(record);
    }
    return detections;
  }

  /**
   * Convenience for the spawner plane: compute the mission signature
   * via {@link signatureFor} and note it in one call. Returns the
   * detection record when the note crossed a threshold multiple.
   */
  noteSpawn(
    rootId: string,
    templateId: string,
    instruction: string,
    context: Readonly<Record<string, string>>,
    involvedAgents?: readonly PrefixedId[],
  ): CycleDetectionRecord | null {
    return this.note(rootId, this.signatureFor(templateId, instruction, context), involvedAgents);
  }

  // -------------------------------------------------------------------------
  // Window inspection
  // -------------------------------------------------------------------------

  /** The rolling window of a root (oldest first; a fresh copy). */
  windowOf(rootId: string): readonly NotedSignature[] {
    return [...(this.windows.get(rootId) ?? [])];
  }

  /** Signature → in-window count for a root. */
  countsOf(rootId: string): Readonly<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const entry of this.windows.get(rootId) ?? []) {
      counts[entry.signature] = (counts[entry.signature] ?? 0) + 1;
    }
    return counts;
  }

  /**
   * Signature → count over the last `windowMs` sim-milliseconds only.
   * Time-scoped recounting complements the count window: a root that
   * hammered a mission an hour ago is not "hot" right now.
   */
  recentCountsOf(rootId: string, windowMs: number): Readonly<Record<string, number>> {
    const nowMs = this.clock.rawMs();
    const counts: Record<string, number> = {};
    for (const entry of this.windows.get(rootId) ?? []) {
      if (nowMs - entry.atMs > windowMs) continue;
      counts[entry.signature] = (counts[entry.signature] ?? 0) + 1;
    }
    return counts;
  }

  /** The most frequent signature in a root's window (ties → earliest arrival). */
  modalSignatureOf(rootId: string): { readonly signature: string; readonly count: number } | null {
    const window = this.windows.get(rootId) ?? [];
    if (window.length === 0) return null;
    const counts = new Map<string, number>();
    let best: { signature: string; count: number } | null = null;
    for (const entry of window) {
      const count = (counts.get(entry.signature) ?? 0) + 1;
      counts.set(entry.signature, count);
      if (best === null || count > best.count) best = { signature: entry.signature, count };
    }
    return best;
  }

  /**
   * The modal-ratio metric of a root: the modal signature's share of
   * the window (0 for empty windows, 1 when every entry is identical).
   * The dashboard colors spawn "heat" from this number.
   */
  similarSignatureRatio(rootId: string): number {
    const window = this.windows.get(rootId) ?? [];
    if (window.length === 0) return 0;
    const modal = this.modalSignatureOf(rootId);
    return modal === null ? 0 : modal.count / window.length;
  }

  /** Quick heat check: modal ratio ≥ `heatThreshold` (default 0.5). */
  isHot(rootId: string, heatThreshold = 0.5): boolean {
    return this.similarSignatureRatio(rootId) >= heatThreshold;
  }

  /** Time-shape statistics of one root's window (ages, span, distinct). */
  windowStatisticsOf(rootId: string): WindowStatistics {
    const window = this.windows.get(rootId) ?? [];
    if (window.length === 0) {
      return { rootId, size: 0, distinct: 0, oldestAgeMs: null, newestAgeMs: null, spanMs: null };
    }
    const nowMs = this.clock.rawMs();
    const oldest = window[0] as NotedSignature;
    const newest = window[window.length - 1] as NotedSignature;
    const distinct = new Set(window.map((entry) => entry.signature)).size;
    return {
      rootId,
      size: window.length,
      distinct,
      oldestAgeMs: nowMs - oldest.atMs,
      newestAgeMs: nowMs - newest.atMs,
      spanMs: window.length < 2 ? null : newest.atMs - oldest.atMs,
    };
  }

  /** Full inspection of one root's window (counts, modal, ratio, pressure). */
  inspect(rootId: string): WindowInspection {
    const window = this.windows.get(rootId) ?? [];
    const modal = this.modalSignatureOf(rootId);
    const modalRatio = this.similarSignatureRatio(rootId);
    let pressure = 0;
    if (modal !== null) {
      const remainder = modal.count % this.threshold;
      pressure = (remainder === 0 ? this.threshold : remainder) / this.threshold;
    }
    return {
      rootId,
      signatures: window.map((entry) => entry.signature),
      capacity: this.windowCapacity(),
      counts: this.countsOf(rootId),
      modal,
      modalRatio,
      pressure,
    };
  }

  /**
   * Would noting this signature for this root cross a detection
   * threshold right now? A pure prediction — the guard and the
   * dashboard use it to warn before the loop is formally flagged.
   */
  wouldDetect(rootId: string, signature: string): boolean {
    const window = this.windows.get(rootId) ?? [];
    const count = window.filter((entry) => entry.signature === signature).length + 1;
    return count >= this.threshold && count % this.threshold === 0;
  }

  // -------------------------------------------------------------------------
  // Fleet-wide analysis
  // -------------------------------------------------------------------------

  /**
   * Roots ranked by spawn heat (modal ratio descending, then window
   * size, then root id for full determinism). The dashboard's "hottest
   * roots" panel and the reaper's attention heuristics consume it.
   */
  hottestRoots(limit?: number): readonly RootHeat[] {
    const entries: RootHeat[] = [...this.windows.keys()].map((rootId) => ({
      rootId,
      modalRatio: this.similarSignatureRatio(rootId),
      windowSize: (this.windows.get(rootId) ?? []).length,
      detections: this.records.filter((record) => record.rootId === rootId).length,
    }));
    entries.sort((a, b) => {
      if (a.modalRatio !== b.modalRatio) return b.modalRatio - a.modalRatio;
      if (a.windowSize !== b.windowSize) return b.windowSize - a.windowSize;
      return a.rootId < b.rootId ? -1 : a.rootId > b.rootId ? 1 : 0;
    });
    return limit === undefined ? entries : entries.slice(0, limit);
  }

  /**
   * Signatures that appear in MORE than one root (a fleet-wide loop
   * pattern — e.g. a trigger storm rendering identical missions).
   * Returns them sorted by the number of roots, descending.
   */
  crossRootDuplicates(): readonly CrossRootDuplicate[] {
    const bySignature = new Map<string, Set<PrefixedId>>();
    for (const [rootId, window] of this.windows) {
      for (const entry of window) {
        const roots = bySignature.get(entry.signature) ?? new Set<PrefixedId>();
        roots.add(rootId);
        bySignature.set(entry.signature, roots);
      }
    }
    const duplicates: CrossRootDuplicate[] = [];
    for (const [signature, roots] of bySignature) {
      if (roots.size > 1) duplicates.push({ signature, rootIds: [...roots].sort() });
    }
    return duplicates.sort((a, b) => b.rootIds.length - a.rootIds.length || (a.signature < b.signature ? -1 : 1));
  }

  // -------------------------------------------------------------------------
  // Records + configuration
  // -------------------------------------------------------------------------

  /** All detection records (oldest first), optionally filtered by root. */
  recordsOf(rootId?: string): readonly CycleDetectionRecord[] {
    const all = [...this.records];
    return rootId === undefined ? all : all.filter((record) => record.rootId === rootId);
  }

  /** Look up one detection record by id. */
  recordById(recordId: PrefixedId): CycleDetectionRecord | null {
    return this.records.find((record) => record.recordId === recordId) ?? null;
  }

  /** The configured threshold. */
  thresholdValue(): number {
    return this.threshold;
  }

  /**
   * Change the threshold (≥ 2). Existing windows are kept — their caps
   * re-derive lazily on the next note, and counts re-evaluate against
   * the new threshold.
   */
  setThreshold(threshold: number): void {
    if (!Number.isInteger(threshold) || threshold < 2) {
      throw new EdaoError('EDAO_INVALID', `cycle signature threshold must be an integer ≥ 2 (got ${JSON.stringify(threshold)})`, {
        threshold,
      });
    }
    this.threshold = threshold;
  }

  /** The per-root window capacity: always `threshold × 4`. */
  windowCapacity(): number {
    return this.threshold * 4;
  }

  /** Roots currently tracked (arrival order). */
  trackedRoots(): readonly string[] {
    return [...this.windows.keys()];
  }

  // -------------------------------------------------------------------------
  // Snapshot + restore + reset
  // -------------------------------------------------------------------------

  /**
   * Snapshot one root's window (persistence hook). Detection records
   * are NOT included — they live in the event journal; restores replay
   * the journal instead of regenerating events.
   */
  snapshotOf(rootId: string): readonly NotedSignature[] {
    return [...(this.windows.get(rootId) ?? [])];
  }

  /** Snapshot EVERY tracked root (whole-detector persistence hook). */
  snapshotAll(): CycleDetectorSnapshot {
    return {
      threshold: this.threshold,
      roots: [...this.windows.keys()].map((rootId) => ({ rootId, entries: this.snapshotOf(rootId) })),
    };
  }

  /**
   * Restore the whole detector from a snapshot. Replaces all windows
   * (silently — no detections, no events) and adopts the snapshotted
   * threshold when it passes validation. Entries beyond capacity drop
   * from the tail.
   */
  restoreAll(snapshot: CycleDetectorSnapshot): void {
    this.windows.clear();
    if (Number.isInteger(snapshot.threshold) && snapshot.threshold >= 2) {
      this.threshold = snapshot.threshold;
    }
    for (const root of snapshot.roots) {
      this.restoreWindow(root.rootId, root.entries);
    }
  }

  /**
   * Restore a root's window from a snapshot (entries oldest first).
   * Entries beyond the current capacity are dropped from the tail; no
   * detection is re-evaluated and no event is published — restores are
   * silent state transfers.
   */
  restoreWindow(rootId: string, entries: readonly NotedSignature[]): void {
    const cap = this.windowCapacity();
    this.windows.set(rootId, entries.slice(0, cap).map((entry) => ({ ...entry, involved: [...entry.involved] })));
  }

  /**
   * Reset tracking. With a `rootId`: forget that root's window
   * (detection records are audit history and stay). Without one:
   * forget every window AND the detection records — a clean slate as
   * used by simulation resets.
   */
  reset(rootId?: string): void {
    if (rootId === undefined) {
      this.windows.clear();
      this.records.length = 0;
      return;
    }
    this.windows.delete(rootId);
  }

  /** Aggregate detector counters. */
  stats(): CycleDetectorStats {
    return {
      roots: this.windows.size,
      totalNotes: this.totalNotes,
      detections: this.records.length,
      threshold: this.threshold,
    };
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  /** Render one root's window as a deterministic operator-facing block. */
  render(rootId: string): string {
    const inspection = this.inspect(rootId);
    if (inspection.signatures.length === 0) return `root ${rootId}: no signatures noted`;
    const lines = inspection.signatures.map((signature, index) => `${index + 1}. ${signature}`);
    const modal = inspection.modal === null ? 'none' : `${inspection.modal.signature} ×${inspection.modal.count}`;
    return [
      `root ${rootId}: ${inspection.signatures.length}/${inspection.capacity} signature(s):`,
      ...lines,
      `  modal: ${modal} (ratio ${inspection.modalRatio.toFixed(2)}, pressure ${(inspection.pressure * 100).toFixed(0)}%)`,
    ].join('\n');
  }

  /**
   * A full human explanation of one root's loop status: window shape,
   * modal pressure, detection history and an advice sentence. Pure —
   * used by the CLI `cycles` command and the dashboard tooltips.
   */
  explain(rootId: string): string {
    const inspection = this.inspect(rootId);
    const detections = this.recordsOf(rootId);
    if (inspection.signatures.length === 0) {
      return `root ${rootId} has noted no spawns yet; nothing to analyze.`;
    }
    const parts: string[] = [];
    parts.push(
      `${inspection.signatures.length} signature(s) in the rolling window (capacity ${inspection.capacity}, threshold ${this.threshold}).`,
    );
    if (inspection.modal !== null) {
      parts.push(
        `The dominant mission signature ${inspection.modal.signature} accounts for ${(inspection.modalRatio * 100).toFixed(0)}% of the window (pressure ${(inspection.pressure * 100).toFixed(0)}%).`,
      );
    }
    if (detections.length > 0) {
      const last = detections[detections.length - 1] as CycleDetectionRecord;
      parts.push(`${detections.length} cycle detection(s) recorded; the latest at ${last.detectedAt} involved ${last.terminatedAgentIds.length} agent(s).`);
      parts.push('Terminating the repeating spawner or widening its mission breaks the loop.');
    } else {
      parts.push('No cycle has been detected for this root so far.');
    }
    const duplicates = this.crossRootDuplicates().filter((duplicate) => duplicate.rootIds.includes(rootId));
    if (duplicates.length > 0) {
      parts.push(`Note: ${duplicates.length} of its signature(s) also appear under other roots — check fleet-wide triggers.`);
    }
    return parts.join(' ');
  }
}

/** Render a detection record as one operator-facing line (CLI/dashboard). */
export function renderCycleRecord(record: CycleDetectionRecord): string {
  const chain = record.signatures.map((signature) => truncate(signature, 8)).join(' → ');
  return `cycle ${record.recordId} on root ${record.rootId}: ${chain} (threshold ${record.threshold}, at ${record.detectedAt})`;
}

/** Factory: build a cycle detector over injected clock + bus. */
export function createCycleDetector(deps: CycleDetectorDeps): CycleDetector {
  return new CycleDetector(deps);
}
