/**
 * L4 adapter: in-memory HarnessSourceStore used by the agent to fork harness
 * trees during evolution (mirrors the L4 test fake; kept here so the agent
 * module is self-contained without importing test helpers).
 */
import { sha256 } from '../core/utils/crypto.js';
import type { HarnessSourceStore } from '../l4/ports.js';

/** Minimal in-memory HarnessSourceStore. */
export class MemSourceStore implements HarnessSourceStore {
  private files = new Map<string, string>();

  static fromTree(files: Record<string, string>): MemSourceStore {
    const s = new MemSourceStore();
    for (const [p, c] of Object.entries(files)) s.files.set(p, c);
    return s;
  }

  async listFiles(prefix?: string): Promise<string[]> {
    return [...this.files.keys()].filter((p) => (prefix ? p.startsWith(prefix) : true)).sort();
  }

  async readFile(p: string): Promise<string> {
    const c = this.files.get(p);
    if (c === undefined) throw new Error(`file not found: ${p}`);
    return c;
  }

  async writeFile(p: string, content: string): Promise<void> {
    this.files.set(p, content);
  }

  async deleteFile(p: string): Promise<void> {
    this.files.delete(p);
  }

  async treeHash(): Promise<string> {
    const canonical = [...this.files.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([p, c]) => `${p}:${c.length}:${c}`)
      .join('|');
    return sha256(canonical);
  }

  async fork(): Promise<HarnessSourceStore> {
    return MemSourceStore.fromTree(Object.fromEntries(this.files));
  }
}
