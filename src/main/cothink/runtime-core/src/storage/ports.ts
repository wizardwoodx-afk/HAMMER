import { err, ok, type Result } from '../../../kernel/src/foundation.js';

/** Minimal file surface a host must provide for durable persistence.
 *  All methods are async so remote/bridged hosts fit in. */
export interface FileSystemPort {
  /** Read a whole file as UTF-8 text; resolves null when missing. */
  readFile(path: string): Promise<string | null>;
  /** Atomically replace a file (write temp + rename semantics). */
  writeFile(path: string, text: string): Promise<void>;
  /** Append one line to a journal file (created on demand). */
  appendLine(path: string, line: string): Promise<void>;
  /** Delete a file if present. */
  removeFile(path: string): Promise<void>;
  /** List basenames under a directory (no extension), e.g. journal shards. */
  listFiles(directory: string): Promise<readonly string[]>;
}

/** A persisted, namespaced record envelope. */
export interface StoredRecord<T = unknown> {
  readonly key: string;
  readonly namespace: string;
  readonly value: T;
  readonly version: number;
  readonly writtenAt: number;
  /** Monotonic write sequence inside the namespace. */
  readonly seq: number;
}

/** Namespaced durable key/value persistence. */
export interface KeyValueStore {
  /** Read one record; null when absent. */
  get<T = unknown>(namespace: string, key: string): Promise<StoredRecord<T> | null>;
  /** Write one record (upsert). Version conflict → CONFLICT when
   *  `expectedVersion` is supplied and does not match. */
  put<T>(namespace: string, key: string, value: T, expectedVersion?: number): Promise<Result<StoredRecord<T>, StorageFailure>>;
  /** Delete one record; resolves true when something was removed. */
  delete(namespace: string, key: string): Promise<boolean>;
  /** List every record in a namespace (ordered by seq). */
  list<T = unknown>(namespace: string): Promise<readonly StoredRecord<T>[]>;
  /** Remove an entire namespace; returns the number of keys removed. */
  dropNamespace(namespace: string): Promise<number>;
  /** Count of namespaces currently tracked. */
  namespaceCount(): Promise<number>;
  /** Flush pending buffered writes (durable stores only). */
  flush(): Promise<void>;
  /** Close the store; flushes first. */
  close(): Promise<void>;
}

/** Storage failure taxonomy local to the storage layer. */
export type StorageFailure =
  | { readonly code: 'INVALID_INPUT'; readonly message: string }
  | { readonly code: 'CONFLICT'; readonly message: string }
  | { readonly code: 'IO'; readonly message: string }
  | { readonly code: 'CORRUPT'; readonly message: string };

/** Result helpers bound to the storage failure type. */
export type StorageResult<T> = Result<T, StorageFailure>;

/** Serialize a value to a journal line (compact JSON, one record). */
export function encodeJournalLine(record: StoredRecord): string {
  return JSON.stringify({ op: 'put', ...record });
}

/** Serialize a tombstone for deletions. */
export function encodeTombstoneLine(namespace: string, key: string, at: number, version?: number): string {
  return JSON.stringify({ op: 'del', namespace, key, at, ...(version === undefined ? {} : { version }) });
}

export type ParsedJournalLine =
  | { readonly kind: 'skip' }
  | { readonly kind: 'put'; readonly record: StoredRecord }
  | { readonly kind: 'del'; readonly namespace: string; readonly key: string; readonly version?: number };

/** Parse one journal line; CORRUPT when malformed. */
export function parseJournalLine(line: string): Result<ParsedJournalLine, StorageFailure> {
  if (line.trim().length === 0) {
    return ok({ kind: 'skip' });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return err({ code: 'CORRUPT', message: 'journal line is not valid JSON' });
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return err({ code: 'CORRUPT', message: 'journal line is not an object' });
  }
  const entry = parsed as Record<string, unknown>;
  if (entry['op'] === 'del') {
    if (typeof entry['namespace'] !== 'string' || typeof entry['key'] !== 'string') {
      return err({ code: 'CORRUPT', message: 'tombstone missing namespace/key' });
    }
    return ok({
      kind: 'del',
      namespace: entry['namespace'],
      key: entry['key'],
      version: typeof entry['version'] === 'number' ? entry['version'] : undefined,
    });
  }
  if (entry['op'] !== 'put') {
    return err({ code: 'CORRUPT', message: `unknown op "${String(entry['op'])}"` });
  }
  if (typeof entry['namespace'] !== 'string' || typeof entry['key'] !== 'string' || typeof entry['seq'] !== 'number') {
    return err({ code: 'CORRUPT', message: 'record missing namespace/key/seq' });
  }
  const record: StoredRecord = {
    key: entry['key'],
    namespace: entry['namespace'],
    value: entry['value'],
    version: typeof entry['version'] === 'number' ? entry['version'] : 1,
    writtenAt: typeof entry['writtenAt'] === 'number' ? entry['writtenAt'] : 0,
    seq: entry['seq'],
  };
  return ok({ kind: 'put', record });
}

/** Validate a namespace segment: letters, digits, dash, underscore only. */
export function isValidNamespace(namespace: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(namespace);
}

/** Validate a key segment: printable, no path separators, bounded length. */
export function isValidKey(key: string): boolean {
  return key.length > 0 && key.length <= 256 && !key.includes('/') && !key.includes('\\') && !key.includes('..');
}
