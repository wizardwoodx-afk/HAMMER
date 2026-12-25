/**
 * File-backed key/value store.
 *
 * Each namespace gets an append-only journal of puts and tombstones plus an
 * optional compacted snapshot. Loading replays the snapshot then the journal.
 * Corrupt lines are skipped and counted so a crash mid-write cannot trap a
 * whole namespace.
 */

import { err, ok, encodeJournalLine, encodeTombstoneLine, isValidKey, isValidNamespace, parseJournalLine } from "./ports.js";
import type { FileSystemPort, KeyValueStore, StorageResult, StoredRecord } from "./ports.js";

export interface FileStoreOptions {
  /** Host-bound filesystem port. */
  readonly fs: FileSystemPort;
  /** Root directory for all state. */
  readonly root: string;
  /** Journal lines per namespace before compaction; default 2048. */
  readonly compactAfterLines?: number;
  /** Buffer mutations until flush; default false. */
  readonly buffered?: boolean;
  /** Clock for writtenAt stamps; defaults to Date.now(). */
  readonly now?: () => number;
}

interface MutableRecord {
  key: string;
  value: unknown;
  version: number;
  writtenAt: number;
  seq: number;
}

const SNAPSHOT_FORMAT = "cothink-kv-snapshot";

export class FileKeyValueStore implements KeyValueStore {
  private readonly fs: FileSystemPort;
  private readonly root: string;
  private readonly compactAfter: number;
  private readonly buffered: boolean;
  private readonly now: () => number;
  private readonly tables = new Map<string, Map<string, MutableRecord>>();
  private readonly seqCounters = new Map<string, number>();
  private readonly deletedVersions = new Map<string, Map<string, number>>();
  private readonly loaded = new Set<string>();
  private readonly pendingLines: string[] = [];
  private readonly journalLineCounts = new Map<string, number>();
  private corruptLines = 0;
  private closed = false;

  constructor(options: FileStoreOptions) {
    this.fs = options.fs;
    this.root = options.root.replace(/\/+$/, "");
    this.compactAfter = options.compactAfterLines ?? 2_048;
    this.buffered = options.buffered ?? false;
    this.now = options.now ?? (() => Date.now());
  }

  private async loadNamespace(namespace: string): Promise<void> {
    if (this.loaded.has(namespace)) return;
    this.loaded.add(namespace);
    const table = new Map<string, MutableRecord>();
    const deleted = new Map<string, number>();
    this.tables.set(namespace, table);
    this.deletedVersions.set(namespace, deleted);

    const snapshotRaw = await this.safeRead(this.snapshotPath(namespace));
    if (snapshotRaw !== null) {
      const parsed = this.parseSnapshot(snapshotRaw);
      if (parsed.ok) {
        for (const record of parsed.value.records) table.set(record.key, record);
        for (const [key, version] of parsed.value.deleted) deleted.set(key, version);
      } else {
        this.corruptLines += 1;
      }
    }

    const journalRaw = await this.safeRead(this.journalPath(namespace));
    if (journalRaw === null) {
      // Snapshot-only namespace: seed the sequence counter from the snapshot,
      // or new writes restart at 1 and break replay ordering.
      let snapshotMax = 0;
      for (const record of table.values()) if (record.seq > snapshotMax) snapshotMax = record.seq;
      this.seqCounters.set(namespace, Math.max(this.seqCounters.get(namespace) ?? 0, snapshotMax));
      return;
    }

    let maxSeq = 0;
    for (const line of journalRaw.split("\n")) {
      const parsed = parseJournalLine(line);
      if (!parsed.ok) {
        this.corruptLines += 1;
        continue;
      }
      const entry = parsed.value;
      if (entry.kind === "skip") continue;
      if (entry.kind === "del") {
        if (entry.namespace === namespace) {
          const prior = table.get(entry.key);
          deleted.set(entry.key, entry.version ?? (prior?.version ?? 0) + 1);
          table.delete(entry.key);
        }
        continue;
      }
      if (entry.record.namespace !== namespace) continue;
      table.set(entry.record.key, {
        key: entry.record.key,
        value: entry.record.value,
        version: entry.record.version,
        writtenAt: entry.record.writtenAt,
        seq: entry.record.seq,
      });
      if (entry.record.seq > maxSeq) maxSeq = entry.record.seq;
    }
    this.seqCounters.set(namespace, maxSeq);
    this.journalLineCounts.set(namespace, journalRaw.split("\n").filter((line) => line.trim().length > 0).length);
  }

  async get<T = unknown>(namespace: string, key: string): Promise<StoredRecord<T> | null> {
    this.assertOpen();
    await this.loadNamespace(namespace);
    const record = this.tables.get(namespace)?.get(key);
    return record ? (freeze(record, namespace) as StoredRecord<T>) : null;
  }

  async put<T>(namespace: string, key: string, value: T, expectedVersion?: number): Promise<StorageResult<StoredRecord<T>>> {
    this.assertOpen();
    if (!isValidNamespace(namespace)) {
      return err({ code: "INVALID_INPUT", message: `invalid namespace ${namespace}` });
    }
    if (!isValidKey(key)) {
      return err({ code: "INVALID_INPUT", message: `invalid key ${key.slice(0, 32)}` });
    }
    await this.loadNamespace(namespace);
    const table = this.tables.get(namespace)!;
    const existing = table.get(key);
    if (expectedVersion !== undefined && existing && existing.version !== expectedVersion) {
      return err({
        code: "CONFLICT",
        message: `version conflict on ${namespace}/${key}: expected ${expectedVersion}, have ${existing.version}`,
      });
    }

    const baseVersion = existing?.version ?? this.deletedVersions.get(namespace)?.get(key) ?? 0;
    const record: MutableRecord = {
      key,
      value,
      version: baseVersion + 1,
      writtenAt: this.now(),
      seq: (this.seqCounters.get(namespace) ?? 0) + 1,
    };
    this.seqCounters.set(namespace, record.seq);
    this.deletedVersions.get(namespace)?.delete(key);
    table.set(key, record);

    const line = encodeJournalLine({
      key,
      namespace,
      value,
      version: record.version,
      writtenAt: record.writtenAt,
      seq: record.seq,
    });
    if (this.buffered) {
      this.pendingLines.push(line);
    } else {
      await this.fs.appendLine(this.journalPath(namespace), line);
      this.journalLineCounts.set(namespace, (this.journalLineCounts.get(namespace) ?? 0) + 1);
      await this.maybeCompact(namespace);
    }
    return ok(freeze(record, namespace) as StoredRecord<T>);
  }

  async delete(namespace: string, key: string): Promise<boolean> {
    this.assertOpen();
    await this.loadNamespace(namespace);
    const table = this.tables.get(namespace)!;
    const existing = table.get(key);
    if (!existing) return false;
    const version = existing.version + 1;
    this.deletedVersions.get(namespace)?.set(key, version);
    table.delete(key);
    const line = encodeTombstoneLine(namespace, key, this.now(), version);
    if (this.buffered) {
      this.pendingLines.push(line);
    } else {
      await this.fs.appendLine(this.journalPath(namespace), line);
    }
    return true;
  }

  async list<T = unknown>(namespace: string): Promise<readonly StoredRecord<T>[]> {
    this.assertOpen();
    await this.loadNamespace(namespace);
    return [...(this.tables.get(namespace)?.values() ?? [])]
      .sort((a, b) => a.seq - b.seq)
      .map((record) => freeze(record, namespace) as StoredRecord<T>);
  }

  async dropNamespace(namespace: string): Promise<number> {
    this.assertOpen();
    await this.loadNamespace(namespace);
    const count = this.tables.get(namespace)?.size ?? 0;
    this.tables.delete(namespace);
    this.loaded.delete(namespace);
    this.seqCounters.delete(namespace);
    this.deletedVersions.delete(namespace);
    this.journalLineCounts.delete(namespace);
    await this.fs.removeFile(this.journalPath(namespace)).catch(() => undefined);
    await this.fs.removeFile(this.snapshotPath(namespace)).catch(() => undefined);
    return count;
  }

  async namespaceCount(): Promise<number> {
    this.assertOpen();
    const names = await this.fs.listFiles(this.root).catch(() => [] as readonly string[]);
    const journals = names.filter((name) => name.endsWith(".journal")).map((name) => name.replace(/\.journal$/, ""));
    return new Set<string>([...this.tables.keys(), ...journals]).size;
  }

  async flush(): Promise<void> {
    this.assertOpen();
    if (this.pendingLines.length === 0) return;
    const lines = [...this.pendingLines];
    this.pendingLines.length = 0;
    for (const line of lines) {
      const parsed = parseJournalLine(line);
      if (!parsed.ok || parsed.value.kind === "skip") continue;
      const namespace = parsed.value.kind === "put" ? parsed.value.record.namespace : parsed.value.namespace;
      await this.fs.appendLine(this.journalPath(namespace), line);
      this.journalLineCounts.set(namespace, (this.journalLineCounts.get(namespace) ?? 0) + 1);
    }
  }

  async close(): Promise<void> {
    this.assertOpen();
    await this.flush();
    this.closed = true;
  }

  corruptionCount(): number {
    return this.corruptLines;
  }

  async compact(namespace: string): Promise<void> {
    this.assertOpen();
    await this.loadNamespace(namespace);
    await this.writeSnapshot(namespace);
  }

  private async maybeCompact(namespace: string): Promise<void> {
    if ((this.journalLineCounts.get(namespace) ?? 0) >= this.compactAfter) {
      await this.writeSnapshot(namespace);
    }
  }

  private async writeSnapshot(namespace: string): Promise<void> {
    const records = [...(this.tables.get(namespace)?.values() ?? [])].sort((a, b) => a.seq - b.seq);
    const payload = JSON.stringify({
      format: SNAPSHOT_FORMAT,
      version: 1,
      namespace,
      writtenAt: this.now(),
      records,
      deleted: Object.fromEntries(this.deletedVersions.get(namespace) ?? new Map()),
    });
    await this.fs.writeFile(this.snapshotPath(namespace), payload);
    await this.fs.removeFile(this.journalPath(namespace)).catch(() => undefined);
    this.journalLineCounts.set(namespace, 0);
    this.loaded.delete(namespace);
  }

  private parseSnapshot(raw: string): StorageResult<{
    readonly records: readonly MutableRecord[];
    readonly deleted: ReadonlyMap<string, number>;
  }> {
    try {
      const parsed = JSON.parse(raw) as { format?: string; records?: unknown; deleted?: unknown };
      if (parsed.format !== SNAPSHOT_FORMAT || !Array.isArray(parsed.records)) {
        return err({ code: "CORRUPT", message: "snapshot envelope mismatch" });
      }
      const records: MutableRecord[] = [];
      for (const candidate of parsed.records) {
        const record = candidate as Partial<MutableRecord>;
        if (typeof record["key"] !== "string" || typeof record["seq"] !== "number") continue;
        records.push({
          key: record["key"],
          value: record["value"],
          version: typeof record["version"] === "number" ? record["version"] : 1,
          writtenAt: typeof record["writtenAt"] === "number" ? record["writtenAt"] : 0,
          seq: record["seq"],
        });
      }
      const deleted = new Map<string, number>();
      if (typeof parsed.deleted === "object" && parsed.deleted !== null) {
        for (const [key, value] of Object.entries(parsed.deleted)) {
          if (typeof value === "number") deleted.set(key, value);
        }
      }
      return ok({ records, deleted });
    } catch {
      return err({ code: "CORRUPT", message: "snapshot is not valid JSON" });
    }
  }

  private async safeRead(path: string): Promise<string | null> {
    try {
      return await this.fs.readFile(path);
    } catch {
      return null;
    }
  }

  private journalPath(namespace: string): string {
    return `${this.root}/${namespace}.journal`;
  }

  private snapshotPath(namespace: string): string {
    return `${this.root}/${namespace}.snapshot.json`;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("file store is closed");
  }
}

function freeze(record: MutableRecord, namespace: string): StoredRecord {
  return Object.freeze({
    key: record.key,
    namespace,
    value: record.value,
    version: record.version,
    writtenAt: record.writtenAt,
    seq: record.seq,
  });
}
