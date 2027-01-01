/**
 * Storage ports for the journal-backed key/value layer.
 *
 * Hosts bind their own filesystem through FileSystemPort; the stores built on
 * it stay portable. Records are namespaced, versioned, and ordered by a
 * per-namespace sequence, with tombstones for deletes.
 */

/** Expected-failure result shape used across the storage layer. */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/** Minimal file surface a host binds to its own runtime. */
export interface FileSystemPort {
  /** Read a whole file as UTF-8 text; null when missing. */
  readFile(path: string): Promise<string | null>;
  /** Atomically replace a file. */
  writeFile(path: string, text: string): Promise<void>;
  /** Append one line to a journal file, creating it on demand. */
  appendLine(path: string, line: string): Promise<void>;
  /** Delete a file if present. */
  removeFile(path: string): Promise<void>;
  /** List basenames under a directory. */
  listFiles(directory: string): Promise<readonly string[]>;
}

/** A persisted, namespaced record. */
export interface StoredRecord<T = unknown> {
  readonly key: string;
  readonly namespace: string;
  readonly value: T;
  readonly version: number;
  readonly writtenAt: number;
  readonly seq: number;
}

/** Namespaced durable key/value persistence. */
export interface KeyValueStore {
  get<T = unknown>(namespace: string, key: string): Promise<StoredRecord<T> | null>;
  /** Upsert; a supplied expectedVersion that does not match yields CONFLICT. */
  put<T>(namespace: string, key: string, value: T, expectedVersion?: number): Promise<StorageResult<StoredRecord<T>>>;
  /** Delete one record; true when something was removed. */
  delete(namespace: string, key: string): Promise<boolean>;
  /** Live records in a namespace, ordered by seq. */
  list<T = unknown>(namespace: string): Promise<readonly StoredRecord<T>[]>;
  /** Remove a namespace; returns the number of live keys removed. */
  dropNamespace(namespace: string): Promise<number>;
  /** Number of namespaces currently tracked. */
  namespaceCount(): Promise<number>;
  /** Flush buffered writes. */
  flush(): Promise<void>;
  /** Flush and release the store. */
  close(): Promise<void>;
}

/** Failure taxonomy for the storage layer. */
export type StorageFailure =
  | { readonly code: "INVALID_INPUT"; readonly message: string }
  | { readonly code: "CONFLICT"; readonly message: string }
  | { readonly code: "IO"; readonly message: string }
  | { readonly code: "CORRUPT"; readonly message: string };

export type StorageResult<T> = Result<T, StorageFailure>;

/** One append-only journal entry for a write. */
export function encodeJournalLine(record: StoredRecord): string {
  return JSON.stringify({ op: "put", ...record });
}

/** One append-only journal entry for a delete. */
export function encodeTombstoneLine(namespace: string, key: string, at: number, version?: number): string {
  return JSON.stringify({ op: "del", namespace, key, at, version });
}

export type ParsedJournalLine =
  | { readonly kind: "skip" }
  | { readonly kind: "put"; readonly record: StoredRecord }
  | { readonly kind: "del"; readonly namespace: string; readonly key: string; readonly version?: number };

/** Parse one journal line; malformed lines report CORRUPT. */
export function parseJournalLine(line: string): StorageResult<ParsedJournalLine> {
  if (line.trim().length === 0) return ok({ kind: "skip" });

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return err({ code: "CORRUPT", message: "journal line is not valid JSON" });
  }
  if (typeof parsed !== "object" || parsed === null) {
    return err({ code: "CORRUPT", message: "journal line is not an object" });
  }

  const entry = parsed as Record<string, unknown>;
  if (entry["op"] === "del") {
    if (typeof entry["namespace"] !== "string" || typeof entry["key"] !== "string") {
      return err({ code: "CORRUPT", message: "tombstone missing namespace or key" });
    }
    return ok({
      kind: "del",
      namespace: entry["namespace"],
      key: entry["key"],
      version: typeof entry["version"] === "number" ? entry["version"] : undefined,
    });
  }
  if (entry["op"] !== "put") {
    return err({ code: "CORRUPT", message: `unknown journal op ${String(entry["op"])}` });
  }
  if (
    typeof entry["namespace"] !== "string" ||
    typeof entry["key"] !== "string" ||
    typeof entry["seq"] !== "number"
  ) {
    return err({ code: "CORRUPT", message: "record missing namespace, key or seq" });
  }

  return ok({
    kind: "put",
    record: {
      key: entry["key"],
      namespace: entry["namespace"],
      value: entry["value"],
      version: typeof entry["version"] === "number" ? entry["version"] : 1,
      writtenAt: typeof entry["writtenAt"] === "number" ? entry["writtenAt"] : 0,
      seq: entry["seq"],
    },
  });
}

/** Namespace segments allow letters, digits, dash and underscore. */
export function isValidNamespace(namespace: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(namespace);
}

/** Keys are printable, bounded, and never contain path separators. */
export function isValidKey(key: string): boolean {
  return key.length > 0 && key.length <= 256 && !key.includes("/") && !key.includes("\\") && !key.includes("..");
}
