/**
 * Path policy: canonicalization, containment checks, and traversal defense.
 *
 * Design points (blueprint §5.2):
 *  - Resolve canonical real paths; defend against `..`, symlinks, Unicode
 *    normalization, and case-folding tricks.
 *  - Recheck immediately before write (TOCTOU): `assertRealpathInside` uses
 *    the filesystem's own realpath resolution at call time.
 *  - Never trust a path supplied by the model: every FS path entering the
 *    engine passes through this module.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { CoWorkError } from "@co-think/contracts";

export const STAGING_DIR_NAME = ".cowork-staging";
export const BACKUP_DIR_NAME = ".cowork-backups";
export const CAPSULE_DIR_NAME = ".cowork-capsules";

/** Filesystem adapter so unit tests can exercise policy against real files. */
export interface PathFs {
  realpathSync(path: string): string;
  lstatSync(path: string): { isSymbolicLink(): boolean } | null;
  existsSync(path: string): boolean;
  sep: string;
}

export const defaultPathFs: PathFs = {
  realpathSync: (p) => nodeFs.realpathSync(p),
  lstatSync: (p) => {
    try {
      return nodeFs.lstatSync(p);
    } catch {
      return null;
    }
  },
  existsSync: (p) => nodeFs.existsSync(p),
  sep: nodePath.sep,
};

export type PathPlatform = "posix" | "win32";

export function detectPlatform(): PathPlatform {
  return process.platform === "win32" ? "win32" : "posix";
}

export class PathPolicyError extends CoWorkError {
  constructor(code: "policy/path-escapes-root" | "policy/path-not-canonical" | "common/invalid-input", message: string, userSafeMessage: string) {
    super({ code, message, userSafeMessage });
    this.name = "PathPolicyError";
  }
}

/** Normalize Unicode to NFC so visually identical names hash/compare equal. */
export function normalizeUnicodePath(input: string): string {
  return input.normalize("NFC");
}

function containsCtlChars(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** Convert a Windows-style path to the internal posix-like form. */
export function windowsToInternalPath(input: string): string {
  const replaced = input.replace(/\\/gu, "/");
  const drive = /^([A-Za-z]):\/(.*)$/u.exec(replaced);
  if (drive !== null) {
    return `${drive[1]!.toLowerCase()}:/${drive[2]}`;
  }
  return replaced;
}

/**
 * Canonicalize an absolute path syntactically:
 *  - NFC normalization, control-character rejection
 *  - collapse duplicate separators, resolve `.` and `..` segments
 *  - Windows: unify to `c:/...` form and compare case-insensitively later
 *
 * The result is NOT guaranteed to be the on-disk realpath; use
 * `realpathInside` for that. Symlink `..` escapes can only be caught with
 * filesystem resolution, which is what the guard class does.
 */
export function canonicalizeAbsolute(
  input: string,
  platform: PathPlatform = detectPlatform(),
): string {
  if (typeof input !== "string" || input.length === 0) {
    throw new PathPolicyError("common/invalid-input", "empty path", "A file path was expected.");
  }
  if (input.length > 4096) {
    throw new PathPolicyError("common/invalid-input", "path too long", "That path is too long to handle.");
  }
  if (input.includes("\u0000")) {
    throw new PathPolicyError("common/invalid-input", "NUL byte in path", "That path is not usable.");
  }
  if (containsCtlChars(input)) {
    throw new PathPolicyError("common/invalid-input", "control chars in path", "That path is not usable.");
  }

  let working = normalizeUnicodePath(input);
  if (platform === "win32") {
    working = windowsToInternalPath(working);
  }

  const isAbsolutePosix = working.startsWith("/");
  const isAbsoluteWindows = platform === "win32" && /^[A-Za-z]:\//u.test(working);
  if (!isAbsolutePosix && !isAbsoluteWindows) {
    throw new PathPolicyError(
      "policy/path-not-canonical",
      `relative path rejected: ${JSON.stringify(working.slice(0, 64))}`,
      "Only absolute paths inside the folders you granted can be used.",
    );
  }

  const segments = working.split("/");
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (out.length === 0 || (platform === "win32" && isDriveRoot(out))) {
        throw new PathPolicyError(
          "policy/path-escapes-root",
          "'..' escapes the filesystem root",
          "That path points outside the allowed folders.",
        );
      }
      out.pop();
      continue;
    }
    out.push(segment);
  }

  if (platform === "win32") {
    const [driveSegment] = out;
    if (driveSegment === undefined || !/^[A-Za-z]:$/u.test(driveSegment)) {
      throw new PathPolicyError(
        "policy/path-not-canonical",
        "windows path without drive",
        "Only absolute paths inside the folders you granted can be used.",
      );
    }
    return `${driveSegment.toLowerCase()}/${out.slice(1).join("/")}`;
  }
  return `/${out.join("/")}`;
}

function isDriveRoot(out: readonly string[]): boolean {
  return out.length === 1 && /^[A-Za-z]:$/u.test(out[0] ?? "");
}

/** Compare two canonical paths with platform-appropriate case folding. */
export function pathsEqual(a: string, b: string, platform: PathPlatform = detectPlatform()): boolean {
  if (platform === "win32") {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

/** True when `target` equals `root` or lies underneath it. */
export function isWithinRoot(
  root: string,
  target: string,
  platform: PathPlatform = detectPlatform(),
): boolean {
  const normalizedRoot = canonicalizeAbsolute(root, platform);
  const normalizedTarget = canonicalizeAbsolute(target, platform);
  if (pathsEqual(normalizedRoot, normalizedTarget, platform)) {
    return true;
  }
  const prefix = normalizedRoot.endsWith("/") ? normalizedRoot : `${normalizedRoot}/`;
  const comparable = platform === "win32" ? normalizedTarget.toLowerCase() : normalizedTarget;
  const comparablePrefix = platform === "win32" ? prefix.toLowerCase() : prefix;
  return comparable.startsWith(comparablePrefix);
}

/**
 * Join a user/model-supplied relative segment onto an approved root,
 * rejecting any attempt to escape. Returns the canonical absolute path.
 */
export function resolveWithinRoot(
  root: string,
  relative: string,
  platform: PathPlatform = detectPlatform(),
): string {
  const normalizedRoot = canonicalizeAbsolute(root, platform);
  if (typeof relative !== "string") {
    throw new PathPolicyError("common/invalid-input", "relative path not a string", "A file path was expected.");
  }
  const cleaned = normalizeUnicodePath(relative).replace(/^[/\\]+/u, "");
  if (cleaned.includes("\u0000") || containsCtlChars(cleaned)) {
    throw new PathPolicyError("common/invalid-input", "control chars in relative path", "That path is not usable.");
  }
  const candidate = platform === "win32"
    ? `${normalizedRoot}/${cleaned.replace(/\\/gu, "/")}`
    : `${normalizedRoot}/${cleaned}`;
  const resolved = canonicalizeAbsolute(candidate, platform);
  if (!isWithinRoot(normalizedRoot, resolved, platform)) {
    throw new PathPolicyError(
      "policy/path-escapes-root",
      `resolved path escapes root ${describeRoot(root)}`,
      "That path is outside the folders you granted.",
    );
  }
  return resolved;
}

function describeRoot(root: string): string {
  return `len=${root.length}`;
}

/**
 * Filesystem-resolved containment check. Resolves symlinks via realpath and
 * verifies both target and root land inside each other — this defeats the
 * symlink-to-elsewhere trick that pure lexical checks miss.
 */
export function realpathInside(
  fs: PathFs,
  root: string,
  target: string,
  platform: PathPlatform = detectPlatform(),
): string {
  const canonicalRoot = canonicalizeAbsolute(root, platform);
  const canonicalTarget = canonicalizeAbsolute(target, platform);
  if (!isWithinRoot(canonicalRoot, canonicalTarget, platform)) {
    throw new PathPolicyError(
      "policy/path-escapes-root",
      "lexical check failed",
      "That path is outside the folders you granted.",
    );
  }
  if (!fs.existsSync(canonicalTarget)) {
    // Nonexistent targets are the caller's business (create flows).
    return canonicalTarget;
  }
  const realTarget = fs.realpathSync(canonicalTarget);
  const realRoot = fs.realpathSync(canonicalRoot);
  if (!isWithinRoot(realRoot, realTarget, platform)) {
    throw new PathPolicyError(
      "policy/path-escapes-root",
      "realpath escapes root",
      "That path resolves outside the folders you granted (symlink?).",
    );
  }
  return realTarget;
}

/** A checked path bound to one approved root. */
export interface CheckedPath {
  readonly root: string;
  readonly path: string;
  readonly relative: string;
  readonly platform: PathPlatform;
}

/** Internal app directories must never be readable/writable via tools. */
export function isInternalPath(path: string): boolean {
  const reserved = new Set([STAGING_DIR_NAME, BACKUP_DIR_NAME, CAPSULE_DIR_NAME]);
  const segments = path.split(/[/\\]/u);
  // Case-insensitive: on Windows (and default macOS) `.COWORK-STAGING` is the
  // same directory as `.cowork-staging`, so an exact-case check is a bypass.
  return segments.some((segment) => reserved.has(segment.toLowerCase()));
}

export class RootGuard {
  readonly root: string;
  readonly platform: PathPlatform;
  private readonly fs: PathFs;

  constructor(root: string, fs: PathFs = defaultPathFs, platform: PathPlatform = detectPlatform()) {
    this.root = canonicalizeAbsolute(root, platform);
    this.platform = platform;
    this.fs = fs;
  }

  /** Lexical + realpath check; returns the checked path. */
  check(target: string): CheckedPath {
    const canonical = canonicalizeAbsolute(target, this.platform);
    if (!isWithinRoot(this.root, canonical, this.platform)) {
      throw new PathPolicyError(
        "policy/path-escapes-root",
        "target outside root",
        "That path is outside the folders you granted.",
      );
    }
    const real = realpathInside(this.fs, this.root, canonical, this.platform);
    const relative = real.startsWith(`${this.root}/`)
      ? real.slice(this.root.length + 1)
      : "";
    return { root: this.root, path: real, relative, platform: this.platform };
  }

  /** Check without requiring existence (for create flows). */
  checkAllowMissing(target: string): CheckedPath {
    const canonical = canonicalizeAbsolute(target, this.platform);
    if (!isWithinRoot(this.root, canonical, this.platform)) {
      throw new PathPolicyError(
        "policy/path-escapes-root",
        "target outside root",
        "That path is outside the folders you granted.",
      );
    }
    if (!this.fs.existsSync(canonical)) {
      const relative = canonical.startsWith(`${this.root}/`)
        ? canonical.slice(this.root.length + 1)
        : "";
      return { root: this.root, path: canonical, relative, platform: this.platform };
    }
    return this.check(target);
  }

  /** Recheck immediately before an actual write (TOCTOU mitigation). */
  recheckBeforeWrite(target: string, expectedRealpath: string | null): void {
    const checked = this.checkAllowMissing(target);
    if (checked.path !== canonicalizeAbsolute(expectedRealpath ?? checked.path, this.platform)) {
      throw new PathPolicyError(
        "policy/path-escapes-root",
        "realpath changed between preview and write",
        "That file now resolves somewhere else than when it was previewed. The action was stopped.",
      );
    }
  }

  stagingRoot(): string {
    return `${this.root}/${STAGING_DIR_NAME}`;
  }

  backupRoot(): string {
    return `${this.root}/${BACKUP_DIR_NAME}`;
  }

  /** Internal app directories must never be readable/writable via tools. */
  static isInternalPath(path: string): boolean {
    return isInternalPath(path);
  }
}

/** Multi-root guard over the active grants of one run. */
export class MultiRootGuard {
  private readonly guards: RootGuard[];
  readonly platform: PathPlatform;

  constructor(roots: readonly string[], fs: PathFs = defaultPathFs, platform: PathPlatform = detectPlatform()) {
    this.guards = roots.map((root) => new RootGuard(root, fs, platform));
    this.platform = platform;
  }

  /** Returns the checked path plus the root that matched. */
  checkAny(target: string): { checked: CheckedPath; guard: RootGuard } {
    const canonical = canonicalizeAbsolute(target, this.platform);
    for (const guard of this.guards) {
      if (isWithinRoot(guard.root, canonical, this.platform)) {
        const checked = guard.check(canonical);
        return { checked, guard };
      }
    }
    throw new PathPolicyError(
      "policy/path-escapes-root",
      "no granted root contains target",
      "That path is outside the folders you granted.",
    );
  }

  roots(): readonly string[] {
    return this.guards.map((guard) => guard.root);
  }

  isEmpty(): boolean {
    return this.guards.length === 0;
  }
}

/** Canonical resource id for path-based locking: "fs:<canonical path>". */
export function fsResourceId(canonicalPath: string): string {
  return `fs:${canonicalPath}`;
}

export function directoryResourceId(canonicalDir: string): string {
  return `fs-dir:${canonicalDir}`;
}
