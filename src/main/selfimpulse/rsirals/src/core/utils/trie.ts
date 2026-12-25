/**
 * Prefix trie over strings with longest-prefix matching. Used for topic-name
 * prefix filters, tool-name routing, and config key autocompletion.
 */
export class Trie<T = unknown> {
  private children = new Map<string, Trie<T>>();
  private value: T | undefined;
  private hasValue = false;

  /** Insert `key` with `value`; returns the leaf node (for chaining). */
  insert(key: string, value: T): Trie<T> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    let node: Trie<T> = this;
    for (const ch of key) {
      let child = node.children.get(ch);
      if (!child) {
        child = new Trie<T>();
        node.children.set(ch, child);
      }
      node = child;
    }
    node.value = value;
    node.hasValue = true;
    return node;
  }

  /** Exact lookup. */
  get(key: string): T | undefined {
    const node = this.walk(key);
    return node?.hasValue ? node.value : undefined;
  }

  /** Whether an exact key exists. */
  has(key: string): boolean {
    const node = this.walk(key);
    return node?.hasValue === true;
  }

  /** Node at `prefix` or undefined. */
  private walk(s: string): Trie<T> | undefined {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    let node: Trie<T> | undefined = this;
    for (const ch of s) {
      node = node?.children.get(ch);
      if (!node) return undefined;
    }
    return node;
  }

  /** All entries under `prefix`, sorted by key. */
  entries(prefix = ''): Array<{ key: string; value: T }> {
    const start = this.walk(prefix);
    if (!start) return [];
    const out: Array<{ key: string; value: T }> = [];
    const dfs = (node: Trie<T>, path: string): void => {
      if (node.hasValue) out.push({ key: path, value: node.value as T });
      for (const [ch, child] of [...node.children.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        dfs(child, path + ch);
      }
    };
    dfs(start, prefix);
    return out;
  }

  /** Keys under `prefix` (sorted). */
  keys(prefix = ''): string[] {
    return this.entries(prefix).map((e) => e.key);
  }

  /** All keys stored anywhere in the trie (sorted). */
  allKeys(): string[] {
    return this.keys('');
  }

  /** Remove an exact key; prunes now-empty branches. Returns true if removed. */
  remove(key: string): boolean {
    if (!this.has(key)) return false;
    // collect path
    const path: Array<{ ch: string; node: Trie<T> }> = [];
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    let node: Trie<T> = this;
    for (const ch of key) {
      const child = node.children.get(ch)!;
      path.push({ ch, node: child });
      node = child;
    }
    // leaf: unset value
    node.value = undefined;
    node.hasValue = false;
    // prune empty nodes bottom-up
    for (let i = path.length - 1; i >= 0; i--) {
      const { ch, node: n } = path[i]!;
      if (!n.hasValue && n.children.size === 0) {
        const parent = i === 0 ? this : path[i - 1]!.node;
        parent.children.delete(ch);
      } else {
        break;
      }
    }
    return true;
  }

  /** Longest stored key that is a prefix of `s` (null if none). */
  longestPrefix(s: string): { key: string; value: T } | null {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    let node: Trie<T> = this;
    let best: { key: string; value: T } | null = null;
    let bestLen = -1;
    let currentLen = 0;
    for (const ch of s) {
      const child = node.children.get(ch);
      if (!child) break;
      currentLen++;
      node = child;
      if (child.hasValue) {
        best = { key: s.slice(0, currentLen), value: child.value as T };
        bestLen = currentLen;
      }
    }
    void bestLen;
    return best;
  }

  /** Number of stored keys. */
  get size(): number {
    return this.entries('').length;
  }

  /** Remove everything. */
  clear(): void {
    this.children.clear();
    this.value = undefined;
    this.hasValue = false;
  }
}
