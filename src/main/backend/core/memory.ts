/**
 * ImpulseCore agent — memory.
 *
 * Memory is a hybrid: full-text search over past sessions plus a
 * background summarisation pass, and only the relevant facts are injected into
 * the current prompt. The store is a local JSON ledger, so the same shape
 * is provided over the injected port.
 */
import type { ImpulsePorts, MemoryRecord } from "./types";

export class MemoryManager {
  constructor(private ports: ImpulsePorts) {}

  async list(scope?: string): Promise<MemoryRecord[]> {
    return this.ports.memory.list(scope);
  }

  async add(text: string, scope = "global", tags: string[] = []): Promise<MemoryRecord> {
    const record = await this.ports.memory.add({ text, scope, tags });
    this.ports.emit("agent:memory_written", { id: record.id });
    return record;
  }

  async remove(id: string): Promise<boolean> {
    return this.ports.memory.remove(id);
  }

  /** Keyword search over the ledger. */
  async search(query: string, limit = 8): Promise<MemoryRecord[]> {
    return this.ports.memory.search(query, limit);
  }

  /**
   * The facts worth injecting into the next turn: search first, then summarise
   * only what the search returned, so the prompt stays small.
   */
  async context(query: string, limit = 8): Promise<string> {
    const hits = await this.search(query, limit);
    if (!hits.length) return "";
    const summary = await this.ports.memory.summarize(hits).catch(() => "");
    const body = summary || hits.map((h) => `- ${h.text}`).join("\n");
    return `## What you already know\n${body}`;
  }
}
