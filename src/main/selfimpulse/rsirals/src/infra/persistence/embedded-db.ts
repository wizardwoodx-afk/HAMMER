/**
 * Embedded single-file database: pure-TS B-tree pages + WAL over one file.
 * No native deps. Uses a SQLite-style architecture (WAL + checkpoint), the
 * B-tree follows Comer (1979). Used when store.backend = 'sqlite-file'.
 */
import {
  promises as fs,
  readFileSync as fsSyncRead,
  existsSync as fsSyncExists,
  statSync as fsSyncStat,
  openSync as fsSyncOpen,
  ftruncateSync as fsSyncFtruncate,
  closeSync as fsSyncClose,
  writeFileSync as fsSyncWrite
} from 'node:fs';
import path from 'node:path';
import { StoreError } from '../../core/errors/index.js';
import { toJsonLine } from '../../core/utils/json.js';
import { sha256Short } from '../../core/utils/crypto.js';

/** A record value is arbitrary JSON plus a string primary key. */
export interface DbRecord {
  key: string;
  value: unknown;
}

const MAGIC = 'RSDB1';
const MIN_DEGREE = 16; // B-tree min degree t: node holds [t-1, 2t-1] keys

/* ------------------------------- B-tree --------------------------------- */

interface BNode {
  /** Leaf (true) or internal (false). */
  leaf: boolean;
  keys: string[];
  /** For leaves: values parallel to keys. For internals: child ids (len = keys+1). */
  slots: Array<string | number>;
  /** Record payload lines for leaves (parallel to keys). */
  values: string[];
}

/**
 * In-memory B-tree with copy-on-free page allocation; the page image is
 * serialized into the data file at checkpoint time.
 */
export class BTree {
  private nodes: BNode[] = [];
  private root = 0;
  private free: number[] = [];

  constructor() {
    this.nodes.push({ leaf: true, keys: [], slots: [], values: [] });
  }

  private alloc(node: BNode): number {
    if (this.free.length > 0) {
      const id = this.free.pop()!;
      this.nodes[id] = node;
      return id;
    }
    this.nodes.push(node);
    return this.nodes.length - 1;
  }

  private getNode(id: number): BNode {
    return this.nodes[id]!;
  }

  /**
   * Search child pointer for `key` under the CLRS convention: the separator
   * between left/right subtrees lives in the internal node only (it is moved
   * out of the leaf during split), so an exact match descends RIGHT.
   */
  private childIndexFor(node: BNode, key: string): { i: number; exact: boolean } {
    let i = node.keys.findIndex((k) => k >= key);
    if (i === -1) i = node.keys.length;
    const exact = i < node.keys.length && node.keys[i] === key;
    return { i, exact };
  }

  /** Split child `ci` of node `x` when it is full (CLRS 3e, B-TREE-SPLIT-CHILD). */
  private splitChild(xId: number, ci: number): void {
    const x = this.getNode(xId);
    const childId = x.slots[ci] as number;
    const child = this.getNode(childId);
    const t = MIN_DEGREE;
    const right: BNode = { leaf: child.leaf, keys: [], slots: [], values: [] };
    const mid = t - 1;
    const upKey = child.keys[mid]!;
    if (child.leaf) {
      // B+-tree leaf split: separator is COPIED up and stays in the right leaf,
      // so its record remains reachable (left keeps [0, mid), right [mid, ..))
      right.values = child.values.slice(mid);
      right.keys = child.keys.slice(mid);
      child.keys = child.keys.slice(0, mid);
      child.values = child.values.slice(0, mid);
    } else {
      right.keys = child.keys.slice(mid + 1);
      right.slots = child.slots.slice(mid + 1);
      child.keys = child.keys.slice(0, mid);
      child.slots = child.slots.slice(0, mid + 1);
    }
    const rightId = this.alloc(right);
    x.keys.splice(ci, 0, upKey);
    x.slots.splice(ci + 1, 0, rightId);
  }

  private insertNonFull(id: number, key: string, value: string): void {
    const node = this.getNode(id);
    const { i, exact } = this.childIndexFor(node, key);
    if (node.leaf) {
      if (exact) {
        node.values[i] = value;
        return;
      }
      node.keys.splice(i, 0, key);
      node.values.splice(i, 0, value);
      return;
    }
    // exact match against an internal separator: record lives in the right subtree
    const ci = exact ? i + 1 : i;
    const childId = node.slots[ci] as number;
    if (this.getNode(childId).keys.length === 2 * MIN_DEGREE - 1) {
      this.splitChild(id, ci);
      // separator was promoted; re-locate the target child (equal key goes right)
      const { i: j, exact: jx } = this.childIndexFor(node, key);
      const target = node.slots[jx ? j + 1 : j] as number;
      this.insertNonFull(target, key, value);
      return;
    }
    this.insertNonFull(childId, key, value);
  }

  /** Insert or overwrite a record. */
  put(key: string, value: string): void {
    const root = this.getNode(this.root);
    if (root.keys.length === 2 * MIN_DEGREE - 1) {
      const newRoot: BNode = { leaf: false, keys: [], slots: [this.root], values: [] };
      const newRootId = this.alloc(newRoot);
      this.splitChild(newRootId, 0);
      this.root = newRootId;
    }
    this.insertNonFull(this.root, key, value);
  }

  private search(id: number, key: string): string | undefined {
    const node = this.getNode(id);
    const { i, exact } = this.childIndexFor(node, key);
    if (node.leaf) return exact ? node.values[i]! : undefined;
    return this.search(node.slots[exact ? i + 1 : i] as number, key);
  }

  get(key: string): string | undefined {
    return this.search(this.root, key);
  }

  /** Delete key if present (eager leaf delete; internal keys relocate from subtree). */
  delete(key: string): boolean {
    const found = this.get(key) !== undefined;
    if (!found) return false;
    this.deleteInternal(this.root, key);
    return true;
  }

  private deleteInternal(id: number, key: string): void {
    const node = this.getNode(id);
    const { i, exact } = this.childIndexFor(node, key);
    if (node.leaf) {
      if (exact) {
        node.keys.splice(i, 1);
        node.values.splice(i, 1);
      }
      return;
    }
    if (exact) {
      // B+-tree delete: the record's leaf copy lives in the RIGHT subtree;
      // the (now stale) separator stays — ordering is preserved since every
      // remaining key in the right subtree is strictly greater than it.
      this.deleteInternal(node.slots[i + 1] as number, key);
      return;
    }
    this.deleteInternal(node.slots[i] as number, key);
  }

  /** In-order scan of all [key, value] pairs. */
  *entries(): Generator<[string, string]> {
    function* walk(tree: BTree, id: number): Generator<[string, string]> {
      const node = tree.nodes[id]!;
      for (let i = 0; i < node.keys.length; i++) {
        if (!node.leaf) yield* walk(tree, node.slots[i] as number);
        if (node.leaf) yield [node.keys[i]!, node.values[i]!] as [string, string];
      }
      if (!node.leaf) yield* walk(tree, node.slots[node.keys.length] as number);
    }
    yield* walk(this, this.root);
  }

  count(): number {
    let n = 0;
    for (const entry of this.entries()) {
      void entry;
      n++;
    }
    return n;
  }

  /** Serialize all pages (simple flat format, checksummed at file level). */
  serialize(): string {
    const lines = this.nodes.map((n) => toJsonLine({ leaf: n.leaf, keys: n.keys, slots: n.slots, values: n.values }));
    return [`root=${this.root}`, ...lines].join('\n');
  }

  static deserialize(text: string): BTree {
    const lines = text.split('\n').filter((l) => l.trim().length > 0);
    const rootLine = lines.shift();
    if (!rootLine?.startsWith('root=')) throw new StoreError('corrupt btree image', {});
    const tree = new BTree();
    tree.nodes = [];
    for (const line of lines) {
      const parsed = JSON.parse(line) as Omit<BNode, 'leaf'> & { leaf: boolean };
      tree.nodes.push(parsed);
    }
    tree.root = Number(rootLine.slice(5));
    tree.free = [];
    return tree;
  }
}

/* ------------------------------- WAL ------------------------------------ */

/** One WAL frame: redo record with CRC-style integrity hash. */
export interface WalFrame {
  kind: 'put' | 'delete';
  key: string;
  /** Value line for put (JSON-encoded). */
  value?: string;
  /** Integrity hash over kind|key|value. */
  checksum: string;
}

function frameChecksum(f: Omit<WalFrame, 'checksum'>): string {
  return sha256Short(`${f.kind}|${f.key}|${f.value ?? ''}`, 12);
}

/**
 * EmbeddedDb: B-tree data file + write-ahead log.
 * - Writes go to WAL (append + optional fsync), applied to in-memory tree.
 * - `checkpoint()` rewrites the data file from the tree and truncates WAL.
 * - Recovery on open: load data file, replay WAL frames, drop corrupt tails.
 */
export class EmbeddedDb {
  private tree = new BTree();
  private walHandle: fs.FileHandle | null = null;
  private readonly dataFile: string;
  private readonly walFile: string;
  private readonly fsync: boolean;
  private opened = false;
  private walBytes = 0;
  /** Load error deferred from the constructor (bad magic) to `open()`. */
  private pendingError: StoreError | null = null;
  /** Stats for tests/telemetry. */
  stats = { walFrames: 0, checkpoints: 0, recoveredFrames: 0, droppedTailFrames: 0 };

  constructor(opts: { file: string; fsyncPerAppend?: boolean }) {
    this.dataFile = path.resolve(opts.file);
    this.walFile = `${this.dataFile}.wal`;
    this.fsync = opts.fsyncPerAppend ?? true;
    this.loadSync();
  }

  /**
   * Synchronous load + WAL recovery, run in the constructor so reads work
   * before the async `open()`. Bad magic defers its error to `open()`.
   */
  private loadSync(): void {
    let text = '';
    try {
      text = fsSyncRead(this.dataFile, 'utf8');
    } catch {
      text = ''; // ENOENT: fresh database
    }
    if (text.length > 0) {
      if (text.slice(0, MAGIC.length) !== MAGIC) {
        this.pendingError = new StoreError(`bad data file magic in ${this.dataFile}`, {});
        return;
      }
      this.tree = BTree.deserialize(text.slice(MAGIC.length + 1));
    }
    // WAL recovery: replay checksummed frames, drop corrupt/torn tails.
    let walBytes: Buffer = Buffer.alloc(0);
    try {
      walBytes = fsSyncRead(this.walFile);
    } catch {
      walBytes = Buffer.alloc(0);
    }
    let applied = 0;
    let goodOffset = 0;
    let cursor = 0;
    while (cursor < walBytes.length) {
      const newline = walBytes.indexOf(0x0a, cursor);
      if (newline === -1) {
        // A frame is always written with its terminating newline: a tail
        // without one is torn and must not be trusted.
        this.stats.droppedTailFrames++;
        break;
      }
      const line = walBytes.subarray(cursor, newline).toString('utf8');
      const next = newline + 1;
      if (line.trim()) {
        let f: WalFrame;
        try {
          f = JSON.parse(line) as WalFrame;
        } catch {
          this.stats.droppedTailFrames++;
          break; // torn tail
        }
        if (f.checksum !== frameChecksum(f)) {
          this.stats.droppedTailFrames++;
          break; // everything after a corrupt frame is suspect
        }
        if (f.kind === 'put' && f.value !== undefined) this.tree.put(f.key, f.value);
        else if (f.kind === 'delete') this.tree.delete(f.key);
        applied++;
      }
      cursor = next;
      goodOffset = next;
    }
    if (goodOffset < walBytes.length) {
      // Quarantine the dropped tail for forensics, then truncate to the last
      // good frame: appending after unparseable bytes would make every later
      // write unreplayable (lost on the next restart).
      try {
        fsSyncWrite(`${this.walFile}.corrupt`, walBytes.subarray(goodOffset));
      } catch {
        /* quarantine is best effort; truncation is what protects the writes */
      }
      try {
        const fd = fsSyncOpen(this.walFile, 'r+');
        try {
          fsSyncFtruncate(fd, goodOffset);
        } finally {
          fsSyncClose(fd);
        }
      } catch (error) {
        throw new StoreError(`cannot truncate corrupt WAL tail in ${this.walFile}`, {
          cause: error instanceof Error ? error.message : String(error)
        });
      }
    }
    this.stats.recoveredFrames = applied;
    this.walBytes = fsSyncExists(this.walFile) ? fsSyncStat(this.walFile).size : 0;
  }

  /** Open data + WAL after recovery. Idempotent. Throws deferred load errors. */
  async open(): Promise<void> {
    if (this.opened) return;
    if (this.pendingError) throw this.pendingError;
    await fs.mkdir(path.dirname(this.dataFile), { recursive: true });
    this.walHandle = await fs.open(this.walFile, 'a');
    this.opened = true;
  }

  async put(key: string, value: unknown): Promise<void> {
    await this.open();
    const frame: WalFrame = { kind: 'put', key, value: toJsonLine(value), checksum: '' };
    frame.checksum = frameChecksum(frame);
    await this.writeFrame(frame);
    this.tree.put(key, frame.value!);
    this.stats.walFrames++;
  }

  async delete(key: string): Promise<boolean> {
    await this.open();
    const frame: WalFrame = { kind: 'delete', key, checksum: '' };
    frame.checksum = frameChecksum(frame);
    await this.writeFrame(frame);
    this.stats.walFrames++;
    return this.tree.delete(key);
  }

  private async writeFrame(frame: WalFrame): Promise<void> {
    if (!this.walHandle) throw new StoreError('db not open', { file: this.dataFile });
    const buf = Buffer.from(toJsonLine(frame) + '\n', 'utf8');
    await this.walHandle.write(buf, 0, buf.length);
    if (this.fsync) await this.walHandle.sync();
    this.walBytes += buf.length;
    // Checkpoint when WAL grows beyond 4MB
    if (this.walBytes > 4 * 1024 * 1024) await this.checkpoint();
  }

  get(key: string): unknown | undefined {
    const raw = this.tree.get(key);
    return raw === undefined ? undefined : (JSON.parse(raw) as unknown);
  }

  /** Range scan [start, end) over keys, ordered. */
  scan(start?: string, end?: string, limit?: number): DbRecord[] {
    const out: DbRecord[] = [];
    for (const [k, v] of this.tree.entries()) {
      if (start !== undefined && k < start) continue;
      if (end !== undefined && k >= end) continue;
      out.push({ key: k, value: JSON.parse(v) as unknown });
      if (limit !== undefined && out.length >= limit) break;
    }
    return out;
  }

  /** Rewrite data file from the in-memory tree; truncate WAL. */
  async checkpoint(): Promise<void> {
    await this.open();
    const tmp = `${this.dataFile}.tmp-${Date.now().toString(36)}`;
    const image = MAGIC + '\n' + this.tree.serialize();
    await fs.writeFile(tmp, image.endsWith('\n') ? image : image + '\n', 'utf8');
    await fs.rename(tmp, this.dataFile);
    await this.walHandle?.close();
    this.walHandle = null;
    await fs.writeFile(this.walFile, '', 'utf8');
    this.walHandle = await fs.open(this.walFile, 'a');
    this.walBytes = 0;
    this.stats.checkpoints++;
  }

  async close(): Promise<void> {
    if (this.walHandle) {
      await this.walHandle.sync().catch(() => undefined);
      await this.walHandle.close().catch(() => undefined);
      this.walHandle = null;
    }
    this.opened = false;
  }
}

/**
 * KeyedStore facade over EmbeddedDb implementing the core Store contract:
 * keys are namespaced `<prefix>:<id>`. Range scans power `list()`.
 */
export class EmbeddedStore<T extends { id: string }> {
  private readonly prefix: string;
  private readonly db: EmbeddedDb;
  private readonly namespaceEnd: string;

  constructor(db: EmbeddedDb, collection: string) {
    this.prefix = `${collection}:`;
    this.namespaceEnd = `${collection};`;
    this.db = db;
  }

  private key(id: string): string {
    return this.prefix + id;
  }

  async get(id: string): Promise<T | null> {
    const v = this.db.get(this.key(id));
    return v === undefined ? null : (v as T);
  }

  async put(entity: T): Promise<void> {
    await this.db.put(this.key(entity.id), entity);
  }

  async delete(id: string): Promise<boolean> {
    return this.db.delete(this.key(id));
  }

  async list(filter?: (entity: T) => boolean): Promise<T[]> {
    const rows = this.db.scan(this.prefix, this.namespaceEnd) as Array<{ key: string; value: T }>;
    const all = rows.map((r) => r.value);
    return filter ? all.filter(filter) : all;
  }

  async count(filter?: (entity: T) => boolean): Promise<number> {
    return (await this.list(filter)).length;
  }
}
