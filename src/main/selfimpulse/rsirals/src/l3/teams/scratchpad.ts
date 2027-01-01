// Shared team scratchpad: structured key-value working memory exchanged
// through the message bus so roles coordinate state without prompt bloat.

import { newId, estimateTokens } from '../base.js';
import type { TeamMessage } from '../types.js';

export interface ScratchpadEntry {
  readonly key: string;
  readonly value: string;
  readonly author: string;
  readonly round: number;
  readonly at: number;
}

export interface ScratchpadLimits {
  readonly maxEntries: number;
  readonly maxCharsPerEntry: number;
  readonly maxTotalChars: number;
}

export const DEFAULT_SCRATCHPAD_LIMITS: Readonly<ScratchpadLimits> = {
  maxEntries: 64,
  maxCharsPerEntry: 2000,
  maxTotalChars: 16_000,
};

export class TeamScratchpad {
  private readonly entries = new Map<string, ScratchpadEntry>();
  private readonly limits: ScratchpadLimits;

  constructor(limits: Partial<ScratchpadLimits> = {}) {
    this.limits = { ...DEFAULT_SCRATCHPAD_LIMITS, ...limits };
  }

  /** Write a value; evicts oldest entries when the entry cap is exceeded. */
  write(key: string, value: string, author: string, round: number): ScratchpadEntry {
    const truncated = value.length > this.limits.maxCharsPerEntry
      ? value.slice(0, this.limits.maxCharsPerEntry - 1) + '…'
      : value;
    const entry: ScratchpadEntry = { key, value: truncated, author, round, at: Date.now() };
    this.entries.set(key, entry);
    while (this.totalChars() > this.limits.maxTotalChars && this.entries.size > 1) {
      const oldest = [...this.entries.values()].sort((a, b) => a.at - b.at)[0];
      this.entries.delete(oldest.key);
    }
    return entry;
  }

  read(key: string): ScratchpadEntry | undefined {
    return this.entries.get(key);
  }

  keys(): readonly string[] {
    return [...this.entries.keys()];
  }

  /** Render the scratchpad as a compact block for prompt injection. */
  render(maxChars = 4000): string {
    const lines = [...this.entries.values()]
      .sort((a, b) => a.round - b.round)
      .map((e) => `[${e.key}] (${e.author}, r${e.round}): ${e.value}`);
    let out = lines.join('\n');
    if (out.length > maxChars) out = out.slice(-maxChars);
    return out;
  }

  /** Convert the scratchpad into a broadcast system message for the bus. */
  toMessage(round: number): TeamMessage {
    const body = this.render();
    return {
      id: newId('msg'),
      from: 'scratchpad',
      to: 'bus',
      kind: 'system',
      content: body,
      round,
      tokens: estimateTokens(body),
      at: Date.now(),
    };
  }

  /** Merge another scratchpad (e.g. across rounds) with dedupe by key. */
  merge(other: readonly ScratchpadEntry[]): void {
    for (const e of other) this.write(e.key, e.value, e.author, e.round);
  }

  snapshot(): readonly ScratchpadEntry[] {
    return [...this.entries.values()];
  }

  size(): number {
    return this.entries.size;
  }

  totalChars(): number {
    return [...this.entries.values()].reduce((acc, e) => acc + e.value.length, 0);
  }

  clear(): void {
    this.entries.clear();
  }
}
