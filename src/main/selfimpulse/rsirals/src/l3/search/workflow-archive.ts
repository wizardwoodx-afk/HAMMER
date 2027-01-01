// Workflow population archive: JSONL-backed persistent store of evaluated
// genomes (conventions: Store interface + JSONL file implementation).

import { mkdirSync, appendFileSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ScoredGenome, WorkflowGenome, WorkflowEvaluation } from '../types.js';
import { genomeSignature } from './genome.js';
import { sha256Hex, fromJsonl } from '../util.js';

export interface ArchiveRecord {
  readonly signature: string;
  readonly genome: WorkflowGenome;
  readonly evaluation: WorkflowEvaluation;
  readonly fitness: number;
  readonly archivedAt: number;
}

export interface WorkflowArchiveOptions {
  readonly path?: string;
  readonly maxRecords?: number;
}

export class WorkflowArchive {
  private readonly records: ArchiveRecord[] = [];
  private readonly maxRecords: number;

  constructor(private readonly options: WorkflowArchiveOptions = {}) {
    this.maxRecords = options.maxRecords ?? 5000;
    if (options.path && existsSync(options.path)) {
      try {
        this.records.push(...fromJsonl<ArchiveRecord>(readFileSync(options.path, 'utf8')));
      } catch {
        // tolerate a corrupt tail; new records still append
      }
    }
  }

  /** Archive an evaluated genome (deduped by structural signature). */
  add(scored: ScoredGenome): ArchiveRecord | undefined {
    const signature = genomeSignature(scored.genome);
    if (this.records.some((r) => r.signature === signature)) return undefined;
    const record: ArchiveRecord = {
      signature,
      genome: scored.genome,
      evaluation: scored.evaluation,
      fitness: scored.fitness,
      archivedAt: Date.now(),
    };
    this.records.push(record);
    if (this.records.length > this.maxRecords) this.records.shift();
    if (this.options.path) {
      mkdirSync(dirname(this.options.path), { recursive: true });
      appendFileSync(this.options.path, JSON.stringify(record) + '\n', 'utf8');
    }
    return record;
  }

  /** Top-k archived genomes by fitness. */
  topK(k: number): readonly ArchiveRecord[] {
    return [...this.records].sort((a, b) => b.fitness - a.fitness).slice(0, k);
  }

  /** Best record ever seen for a topology kind. */
  bestForTopology(kind: WorkflowGenome['topology']): ArchiveRecord | undefined {
    const matching = this.records.filter((r) => r.genome.topology === kind);
    return matching.sort((a, b) => b.fitness - a.fitness)[0];
  }

  /** Lineage lookup: all archived ancestors of a genome. */
  lineageOf(genome: WorkflowGenome): readonly ArchiveRecord[] {
    return genome.lineage
      .map((id) => this.records.find((r) => r.genome.id === id))
      .filter((r): r is ArchiveRecord => r !== undefined);
  }

  bySignature(signature: string): ArchiveRecord | undefined {
    return this.records.find((r) => r.signature === signature);
  }

  size(): number {
    return this.records.length;
  }

  /** Compact the JSONL file to current in-memory records (rewrites file). */
  compact(): void {
    if (!this.options.path) return;
    mkdirSync(dirname(this.options.path), { recursive: true });
    const content = this.records.map((r) => JSON.stringify(r)).join('\n') + '\n';
    writeFileSync(this.options.path, content, 'utf8');
  }

  checksum(): string {
    return sha256Hex(this.records.map((r) => r.signature).join('\n'));
  }
}

/** In-memory archive for tests and ephemeral search runs. */
export class MemoryWorkflowArchive extends WorkflowArchive {
  constructor(maxRecords = 5000) {
    super({ maxRecords });
  }
}
