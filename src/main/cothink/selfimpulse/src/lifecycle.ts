/**
 * Handoff lifecycle and inbox (the SelfImpulse side of the bridge).
 *
 * Capsules expire (TTL), can be archived once SelfImpulse has taken them in,
 * and the shared directory can be scanned without the originating database.
 * Everything here works on the capsule files alone so the two apps stay
 * decoupled: SelfImpulse never opens Home's database.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { HandoffCapsuleSchema, type HandoffCapsule } from "@co-think/contracts";
import type { HandoffRepository } from "@co-think/storage";

export interface LifecycleOptions {
  readonly repository: HandoffRepository;
  readonly outputDir: string;
}

export interface InboxEntry {
  readonly file: string;
  readonly capsule: HandoffCapsule | null;
  /** Why the file could not be parsed, when capsule is null. */
  readonly problem: string | null;
}

export class HandoffLifecycle {
  private readonly repository: HandoffRepository;
  private readonly outputDir: string;

  constructor(options: LifecycleOptions) {
    this.repository = options.repository;
    this.outputDir = options.outputDir;
  }

  /** Capsules SelfImpulse should still see: not archived, not expired. */
  pending(now: string, limit = 100): readonly HandoffCapsule[] {
    return this.repository.pending(now, limit);
  }

  /**
   * Archive a capsule: it leaves the inbox in both apps. The database row
   * stays for the audit trail; the file moves to the archive subdirectory.
   */
  archive(id: string, now: string): boolean {
    const archived = this.repository.archive(id, now);
    if (!archived) {
      return false;
    }
    const source = nodePath.join(this.outputDir, `${id}.json`);
    const archiveDir = nodePath.join(this.outputDir, "archive");
    try {
      if (nodeFs.existsSync(source)) {
        nodeFs.mkdirSync(archiveDir, { recursive: true });
        nodeFs.renameSync(source, nodePath.join(archiveDir, `${id}.json`));
      }
    } catch {
      // The ledger update already succeeded; a missing file is not fatal.
    }
    return true;
  }

  /**
   * Remove expired capsules from the ledger and delete their files. Returns
   * the ids removed so the caller can report the sweep.
   */
  sweepExpired(now: string): readonly string[] {
    const ids = this.repository.purgeExpired(now);
    for (const id of ids) {
      try {
        const file = nodePath.join(this.outputDir, `${id}.json`);
        if (nodeFs.existsSync(file)) {
          nodeFs.rmSync(file);
        }
      } catch {
        // A file that cannot be deleted is left for the next sweep.
      }
    }
    return ids;
  }

  /**
   * Scan the shared directory. Valid capsules parse; anything else is listed
   * with the reason it is not readable — SelfImpulse can show the problem
   * instead of silently skipping it.
   */
  scanInbox(): readonly InboxEntry[] {
    if (!nodeFs.existsSync(this.outputDir)) {
      return [];
    }
    const entries: InboxEntry[] = [];
    for (const name of nodeFs.readdirSync(this.outputDir)) {
      if (!name.endsWith(".json")) {
        continue;
      }
      const file = nodePath.join(this.outputDir, name);
      try {
        const stat = nodeFs.statSync(file);
        if (!stat.isFile() || stat.size > 2_000_000) {
          entries.push({ file: name, capsule: null, problem: "not a readable capsule file (missing or too large)" });
          continue;
        }
        entries.push({ file: name, capsule: HandoffCapsuleSchema.parse(JSON.parse(nodeFs.readFileSync(file, "utf8"))), problem: null });
      } catch (error) {
        entries.push({
          file: name,
          capsule: null,
          problem: error instanceof Error ? `invalid capsule: ${error.message.slice(0, 200)}` : "invalid capsule",
        });
      }
    }
    return entries.sort((a, b) => a.file.localeCompare(b.file));
  }
}
