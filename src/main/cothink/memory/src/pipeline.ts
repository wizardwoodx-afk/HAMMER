/**
 * The memory pipeline: extract -> score -> reconcile -> persist.
 *
 * Candidates are refined one at a time and applied immediately, so a later
 * candidate in the same batch reconciles against what earlier candidates
 * wrote. Persistence is the final, explicit stage through the store's port.
 */

import { MemoryError, toMemoryError } from "./errors.js";
import {
  DEFAULT_PROCESSORS,
  isExtractor,
  processorCounts,
  processorsByStage,
} from "./processors.js";
import type { MemoryExtractor, MemoryProcessor, MemoryRefiner, ProcessorContext } from "./processors.js";
import type { AbsorbOutcome, MemoryStore } from "./store.js";
import { isMemoryKind, isMemorySource } from "./types.js";
import type {
  EpochMs,
  MemoryCandidate,
  MemoryInput,
  MemoryRecord,
  MemoryWrite,
} from "./types.js";

/** Per-run pipeline settings. */
export interface PipelineOptions {
  /** Time to run at; defaults to the store's clock. */
  readonly now?: EpochMs;
  /** Override the processor registry for this run. */
  readonly processors?: readonly MemoryProcessor[];
}

/** What one pipeline run did. */
export interface PipelineResult {
  readonly inputs: number;
  readonly extracted: number;
  /** Candidates a processor dropped. */
  readonly dropped: number;
  readonly created: readonly MemoryRecord[];
  readonly merged: readonly AbsorbOutcome[];
  readonly quarantined: readonly MemoryRecord[];
  /** Whether the run persisted through the store's port. */
  readonly persisted: boolean;
}

/** A reusable pipeline over a fixed processor registry. */
export class MemoryPipeline {
  private readonly processors: readonly MemoryProcessor[];

  constructor(processors: readonly MemoryProcessor[] = DEFAULT_PROCESSORS) {
    this.processors = processors;
  }

  /** Processor counts by stage for this pipeline. */
  get counts(): ReturnType<typeof processorCounts> {
    return processorCounts(this.processors);
  }

  /**
   * Run the pipeline over inputs, applying each candidate as it is refined.
   * Throws a typed MemoryError when an input is malformed or a stage fails.
   */
  run(inputs: readonly MemoryInput[], store: MemoryStore, options: PipelineOptions = {}): PipelineResult {
    const processors = options.processors ?? this.processors;
    const extractors = processors.filter(isExtractor) as readonly MemoryExtractor[];
    const scorers = processorsByStage("score", processors) as readonly MemoryRefiner[];
    const reconcilers = processorsByStage("reconcile", processors) as readonly MemoryRefiner[];
    const now = options.now ?? store.now;
    let context: ProcessorContext = {
      now,
      options: store.memoryOptions,
      existing: store.all(),
    };

    const created: MemoryRecord[] = [];
    const merged: AbsorbOutcome[] = [];
    const quarantined: MemoryRecord[] = [];
    let extracted = 0;
    let dropped = 0;

    try {
      for (const input of inputs) {
        validateInput(input);
        for (const extractor of extractors) {
          for (const raw of extractor.extract(input, context)) {
            extracted++;
            let candidate: MemoryCandidate | null = raw;
            for (const scorer of scorers) {
              if (candidate === null) break;
              candidate = scorer.refine(candidate, context);
            }
            for (const reconciler of reconcilers) {
              if (candidate === null) break;
              candidate = reconciler.refine(candidate, context);
            }
            if (candidate === null) {
              dropped++;
              continue;
            }
            const write = candidateToWrite(candidate);
            if (candidate.decision === "merge" && candidate.mergeInto !== undefined && store.has(candidate.mergeInto)) {
              merged.push(store.absorb(candidate.mergeInto, write));
            } else {
              const result = store.write(write);
              if (result.record.status === "quarantined") quarantined.push(result.record);
              else if (result.outcome === "reinforced") {
                merged.push({ kept: result.record.id, at: write.at, similarity: 1, fingerprint: result.record.fingerprint });
              } else created.push(result.record);
            }
            // Later candidates reconcile against what this one wrote.
            context = { ...context, existing: store.all() };
          }
        }
      }
    } catch (cause) {
      throw toMemoryError(cause, "memory/pipeline-failed");
    }

    return {
      inputs: inputs.length,
      extracted,
      dropped,
      created,
      merged,
      quarantined,
      persisted: false,
    };
  }

  /** Run the pipeline, then persist the store through its port. */
  async runAndPersist(inputs: readonly MemoryInput[], store: MemoryStore, options: PipelineOptions = {}): Promise<PipelineResult> {
    const result = this.run(inputs, store, options);
    await store.persist();
    return { ...result, persisted: true };
  }
}

/** Convert a refined candidate into a store write. */
export function candidateToWrite(candidate: MemoryCandidate): MemoryWrite {
  return {
    kind: candidate.kind,
    content: candidate.content,
    source: candidate.source,
    at: candidate.at,
    salience: candidate.salience,
    confidence: candidate.confidence,
    stabilityDays: candidate.stabilityDays,
    links: candidate.links,
    tags: candidate.tags,
    payload: candidate.payload,
    status: candidate.decision === "quarantine" ? "quarantined" : "active",
  };
}

/** Validate the raw input shape before extraction touches it. */
export function validateInput(input: MemoryInput): void {
  if (typeof input.text !== "string") {
    throw new MemoryError({ code: "memory/invalid-input", message: "memory input text must be a string" });
  }
  if (!Number.isFinite(input.at)) {
    throw new MemoryError({ code: "memory/invalid-input", message: "memory input needs a finite timestamp" });
  }
  if (!isMemorySource(input.source)) {
    throw new MemoryError({ code: "memory/invalid-input", message: `unknown memory source ${String(input.source)}`, details: { source: input.source } });
  }
}

/** Whether a candidate's kind is registered (guards custom processors). */
export function isCandidateKind(candidate: MemoryCandidate): boolean {
  return isMemoryKind(candidate.kind);
}
