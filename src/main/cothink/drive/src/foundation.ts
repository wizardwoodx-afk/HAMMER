/**
 * Local type foundation for the goal-drive package.
 *
 * These three declarations are the only pieces the ported engine needs from
 * outside its own folder. They are kept here so the package is self-contained
 * and every import stays relative.
 */

/** One fs-lite node, matching the terminal boundary the criteria check against. */
export interface FsNode {
  readonly path: string;
  readonly kind: 'file' | 'dir';
  readonly content?: string;
  readonly mode: 'plain' | 'sealed';
  readonly updatedAt: number;
}

/** Health probe result returned by the drive facade. */
export interface HealthReport {
  readonly healthy: boolean;
  readonly detail: string;
}

/** Stable FNV-1a string hash used for checkpoint keys. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
