/**
 * Sandbox filesystem allowlist: prefix-based read/write roots with
 * traversal defense (.. resolution, symlink/junction escape resolved through
 * realpath), path canonicalization, and per-root mode (ro/rw). All sandbox
 * file access must go through pathAllowed(); deny-by-default.
 *
 * Both passes must agree: the lexical pass folds `..` away and applies the
 * Windows case/trailing-dot normalization, then the real-path pass follows
 * links. A path that does not exist yet is judged by its deepest existing
 * ancestor plus the remainder, so a write cannot create its way out.
 */
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { SandboxPolicyError } from '../errors.js';

export interface FsRoot {
  /** Absolute path of the allowed root. */
  root: string;
  mode: 'ro' | 'rw';
  /** Optional glob-ish exclusions (prefix match). */
  excludePrefixes?: string[];
}

/** Normalize a candidate path to an absolute POSIX-ish form. */
export function canonicalizePath(p: string, cwd = process.cwd()): string {
  if (!isAbsolute(p)) return resolve(cwd, p);
  return resolve(p);
}

/**
 * The real path of `p`, or the real path of its deepest existing ancestor
 * with the not-yet-created remainder re-appended.
 */
export function realpathOfDeepestExisting(p: string): string {
  let existing = p;
  const suffix: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(existing);
      return suffix.length === 0 ? real : resolve(real, ...suffix.reverse());
    } catch {
      const parent = dirname(existing);
      if (parent === existing) return p;
      suffix.push(basename(existing));
      existing = parent;
    }
  }
}

/**
 * Comparison form of a resolved path. Windows filesystems are
 * case-insensitive and silently strip trailing dots/spaces per component, so
 * `C:\\ws\\SECRETS.\\k.pem` opens the same file as `C:\\ws\\secrets\\k.pem`;
 * a raw string compare would let it slip past an exclusion.
 */
function comparablePath(p: string): string {
  const resolved = resolve(p).replace(/[\\/]+$/, '') || resolve(p);
  if (process.platform !== 'win32') return resolved;
  return resolved
    .split(sep)
    .map((seg) => seg.replace(/[ .]+$/, ''))
    .join(sep)
    .toLowerCase();
}

/**
 * True when `child` is strictly inside `root` (or equal).
 * Uses resolved segments so `../` traversal cannot escape.
 */
export function isWithin(root: string, child: string): boolean {
  const r = comparablePath(root);
  const c = comparablePath(child);
  if (c === r) return true;
  return c.startsWith(r.endsWith(sep) ? r : r + sep);
}

/** Filesystem allowlist with read/write modes and traversal defense. */
export class FsAllowlist {
  constructor(private readonly roots: FsRoot[]) {}

  /** All configured roots (read-only view). */
  get configured(): readonly FsRoot[] {
    return this.roots;
  }

  /**
   * Check a path for the given mode. Throws SandboxPolicyError on any
   * disallowed access (deny-by-default). Returns the canonical path.
   */
  assertAllowed(path: string, mode: 'read' | 'write', cwd?: string): string {
    if (path.includes('\0')) throw new SandboxPolicyError('null byte in path', { path: 'redacted' });
    const canonical = canonicalizePath(path, cwd);
    // ANY matching root's exclusion is a veto: a narrower root entry with
    // excludePrefixes must punch a hole through broader roots (secrets stay
    // denied even when a wide rw root also contains them).
    let granted = false;
    for (const root of this.roots) {
      const rootCanonical = canonicalizePath(root.root);
      if (!isWithin(rootCanonical, canonical)) continue;
      // Lexical agreement is not containment: follow links on both sides.
      // The target is judged by its deepest existing ancestor, so a not yet
      // created file under a planted junction is still resolved through it.
      const realRoot = realpathOfDeepestExisting(rootCanonical);
      const realTarget = realpathOfDeepestExisting(canonical);
      if (!isWithin(realRoot, realTarget)) {
        throw new SandboxPolicyError(`path resolves outside its allowlist root for ${mode} (symlink escape?)`, { mode });
      }
      const excluded = (root.excludePrefixes ?? []).some((p) => {
        const exclusion = canonicalizePath(resolve(rootCanonical, p));
        // Both the spelling and the resolved file must clear the exclusion:
        // a link inside the root must not reach an excluded directory.
        return isWithin(exclusion, canonical) || isWithin(realpathOfDeepestExisting(exclusion), realTarget);
      });
      if (excluded) {
        throw new SandboxPolicyError(`path is excluded by allowlist policy for ${mode}`, { mode });
      }
      if (mode === 'read' || root.mode === 'rw') granted = true;
    }
    if (granted) return canonical;
    throw new SandboxPolicyError(`path not allowed for ${mode}: outside allowlist roots`, { roots: this.roots.map((r) => r.root), mode });
  }

  /** Non-throwing check (core Sandbox port compatibility). */
  pathAllowed(path: string): boolean {
    try {
      this.assertAllowed(path, 'read');
      return true;
    } catch {
      return false;
    }
  }

  /** True when any root grants write access to the path. */
  canWrite(path: string): boolean {
    try {
      this.assertAllowed(path, 'write');
      return true;
    } catch {
      return false;
    }
  }
}
