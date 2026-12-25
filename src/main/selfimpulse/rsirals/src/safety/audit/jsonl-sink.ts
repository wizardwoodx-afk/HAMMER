/**
 * Audit log file sink: JSONL append-only file with fsync semantics and a
 * read API. The file is the tamper-evidence substrate — OS-level append-only
 * (chattr/ACL) is expected in production; the hash chain detects any
 * in-place mutation regardless.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { AppendSink } from './audit-log.js';

export class JsonlAppendSink implements AppendSink {
  private lines = 0;
  private readonly cache: string[] | null;
  private readonly fd: Promise<import('node:fs/promises').FileHandle>;

  constructor(
    private readonly filePath: string,
    /** Keep lines in memory for fast reads (false for very large logs). */
    cacheLines = true,
  ) {
    this.cache = cacheLines ? [] : null;
    if (existsSync(filePath)) {
      const existing = readFileSync(filePath, 'utf8');
      this.lines = existing.split('\n').filter((l) => l.length > 0).length;
      if (this.cache) this.cache.push(...existing.split('\n').filter((l) => l.length > 0));
    }
    this.fd = open(filePath, 'a');
  }

  async append(line: string): Promise<number> {
    const handle = await this.fd;
    await handle.writeFile(line + '\n', 'utf8');
    this.cache?.push(line);
    return ++this.lines;
  }

  async readFrom(index: number, limit?: number): Promise<string[]> {
    if (this.cache) {
      const slice = this.cache.slice(index, limit !== undefined ? index + limit : undefined);
      return slice;
    }
    const handle = await this.fd;
    const { size } = await handle.stat();
    const buf = Buffer.alloc(size);
    await handle.read(buf, 0, size, 0);
    const all = buf.toString('utf8').split('\n').filter((l) => l.length > 0);
    return all.slice(index, limit !== undefined ? index + limit : undefined);
  }

  async count(): Promise<number> {
    return this.lines;
  }

  /** Flush + close the underlying handle. */
  async close(): Promise<void> {
    const handle = await this.fd;
    await handle.sync().catch(() => undefined);
    await handle.close();
  }

  /** Byte size of the backing file (retention decisions). */
  sizeBytes(): number {
    return existsSync(this.filePath) ? statSync(this.filePath).size : 0;
  }
}
