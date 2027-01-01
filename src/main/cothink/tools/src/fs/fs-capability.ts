/**
 * Scoped filesystem capability: the ONLY way tools touch the disk.
 *
 * Authority comes exclusively from the capabilities policy issued for the
 * current action. There is no ambient fs access inside tool implementations.
 * Internal app directories (.cowork-*) are always invisible here.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import {
  CoWorkError,
  contentHashOfBytes,
  type Capability,
  type GrantOperation,
} from "@co-think/contracts";
import {
  canonicalizeAbsolute,
  detectPlatform,
  isInternalPath,
  realpathInside,
  type CheckedPath,
} from "@co-think/policy";

export class ScopeError extends CoWorkError {
  constructor(message: string, userSafeMessage: string, code: "policy/no-grant" | "policy/path-escapes-root" = "policy/no-grant") {
    super({ code, message, userSafeMessage });
    this.name = "ScopeError";
  }
}

export interface ScopedReadResult {
  readonly text: string;
  readonly bytes: number;
  readonly contentHash: string;
  readonly truncated: boolean;
  readonly realPath: string;
}

export interface ScopedStat {
  readonly exists: boolean;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly size: number;
  readonly modifiedAt: string | null;
  readonly realPath: string;
}

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "yaml", "yml", "html", "css", "js", "mjs",
  "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp",
  "cs", "php", "sh", "bash", "zsh", "fish", "sql", "toml", "ini", "cfg", "conf", "xml", "svg", "log",
]);

export class ScopedFs {
  private readonly capabilities: readonly Capability[];
  readonly platform: ReturnType<typeof detectPlatform>;

  constructor(capabilities: readonly Capability[]) {
    this.platform = detectPlatform();
    /* Capability records may arrive with a native Windows root (C:\\\\...) or
     * a POSIX root. Normalize at this boundary so containment comparisons are
     * always between canonical forms; a raw root would otherwise reject every
     * file on Windows even though the grant was valid. */
    this.capabilities = capabilities.map((capability) => ({
      ...capability,
      canonicalRoot: canonicalizeAbsolute(capability.canonicalRoot, this.platform),
    }));
  }

  rootsWithOperation(operation: GrantOperation): readonly string[] {
    const roots: string[] = [];
    for (const capability of this.capabilities) {
      if (capability.operations.includes(operation)) {
        roots.push(capability.canonicalRoot);
      }
    }
    return roots;
  }

  assertAnyOperation(operation: GrantOperation): void {
    if (this.rootsWithOperation(operation).length === 0) {
      throw new ScopeError(
        `no capability grants ${operation}`,
        `The current permissions do not allow ${operation} in any granted folder.`,
      );
    }
  }

  /**
   * Resolve a path inside one of the capability roots that grants `op`.
   * Lexical + realpath containment enforced; internal dirs rejected.
   */
  check(operation: GrantOperation, target: string): CheckedPath {
    if (isInternalPath(target)) {
      throw new ScopeError(
        "internal directory access rejected",
        "Application internal folders are not accessible.",
        "policy/path-escapes-root",
      );
    }
    let canonical: string;
    try {
      canonical = canonicalizeAbsolute(target, this.platform);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "policy/path-escapes-root" || code === "policy/path-not-canonical") {
        throw new ScopeError(
          `canonicalization failed: ${(error as Error).message}`,
          "That path is outside the folders you granted.",
          "policy/path-escapes-root",
        );
      }
      throw error;
    }
    const granting = this.capabilities.filter(
      (capability) =>
        capability.operations.includes(operation) &&
        (canonical === capability.canonicalRoot || canonical.startsWith(`${capability.canonicalRoot}/`)),
    );
    if (granting.length === 0) {
      throw new ScopeError(
        `no capability covers ${canonical.slice(0, 120)} for ${operation}`,
        "That path is outside the folders you granted (or the permission does not cover this operation).",
      );
    }
    // Innermost root wins for realpath anchoring.
    const innermost = granting.reduce((best, current) =>
      current.canonicalRoot.length > best.canonicalRoot.length ? current : best,
    );
    let real: string;
    try {
      real = realpathInside(
        {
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
        },
        innermost.canonicalRoot,
        canonical,
        this.platform,
      );
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "policy/path-escapes-root") {
        throw new ScopeError(
          "realpath escapes capability root (symlink?)",
          "That path resolves outside the granted folder (symlink?). The action was stopped.",
          "policy/path-escapes-root",
        );
      }
      throw error;
    }
    // Re-check the resolved path: an alias (case variant, 8.3 short name,
    // symlink) can name an internal directory that the raw target did not.
    if (isInternalPath(real)) {
      throw new ScopeError(
        "internal directory access rejected after resolution",
        "Application internal folders are not accessible.",
        "policy/path-escapes-root",
      );
    }
    return {
      root: innermost.canonicalRoot,
      path: real,
      relative: real.startsWith(`${innermost.canonicalRoot}/`) ? real.slice(innermost.canonicalRoot.length + 1) : "",
      platform: this.platform,
    };
  }

  /** Resolve without requiring existence (create flows); lexical-only for
   * missing targets — path policy's realpath check already passes through
   * non-existent paths, so this is the same containment check. */
  checkAllowMissing(operation: GrantOperation, target: string): CheckedPath {
    return this.check(operation, target);
  }

  stat(operation: GrantOperation, target: string): ScopedStat {
    const checked = this.check(operation, target);
    let exists = false;
    let isFile = false;
    let isDirectory = false;
    let size = 0;
    let modifiedAt: string | null = null;
    try {
      const st = nodeFs.statSync(checked.path);
      exists = true;
      isFile = st.isFile();
      isDirectory = st.isDirectory();
      size = st.size;
      modifiedAt = st.mtime.toISOString();
    } catch {
      exists = false;
    }
    return { exists, isFile, isDirectory, size, modifiedAt, realPath: checked.path };
  }

  readText(operation: GrantOperation, target: string, maxBytes: number): ScopedReadResult {
    const checked = this.check(operation, target);
    let stat: nodeFs.Stats;
    try {
      stat = nodeFs.statSync(checked.path);
    } catch {
      throw new CoWorkError({
        code: "tool/target-missing",
        message: `missing file: ${checked.relative}`,
        userSafeMessage: "That file does not exist.",
      });
    }
    if (!stat.isFile()) {
      throw new CoWorkError({
        code: "tool/invalid-arguments",
        message: `not a regular file: ${checked.relative}`,
        userSafeMessage: "That path is not a regular file.",
      });
    }
    const bytes = stat.size;
    let truncated = false;
    let buffer: Buffer;
    if (bytes > maxBytes) {
      const fd = nodeFs.openSync(checked.path, "r");
      try {
        buffer = Buffer.alloc(maxBytes);
        const read = nodeFs.readSync(fd, buffer, 0, maxBytes, 0);
        buffer = buffer.subarray(0, read);
        truncated = true;
      } finally {
        nodeFs.closeSync(fd);
      }
    } else {
      buffer = nodeFs.readFileSync(checked.path);
    }
    const text = decodeText(buffer);
    return {
      text,
      bytes: buffer.length,
      contentHash: contentHashOfBytes(buffer),
      truncated,
      realPath: checked.path,
    };
  }

  readBytes(operation: GrantOperation, target: string, maxBytes: number): { bytes: Uint8Array; truncated: boolean; hash: string } {
    const checked = this.check(operation, target);
    const stat = nodeFs.statSync(checked.path);
    if (stat.size > maxBytes) {
      const fd = nodeFs.openSync(checked.path, "r");
      try {
        const buffer = Buffer.alloc(maxBytes);
        const read = nodeFs.readSync(fd, buffer, 0, maxBytes, 0);
        const slice = buffer.subarray(0, read);
        return { bytes: slice, truncated: true, hash: contentHashOfBytes(slice) };
      } finally {
        nodeFs.closeSync(fd);
      }
    }
    const buffer = nodeFs.readFileSync(checked.path);
    return { bytes: buffer, truncated: false, hash: contentHashOfBytes(buffer) };
  }

  list(operation: GrantOperation, target: string): readonly { name: string; isFile: boolean; isDirectory: boolean; size: number }[] {
    const checked = this.check(operation, target);
    let dirents: nodeFs.Dirent[];
    try {
      dirents = nodeFs.readdirSync(checked.path, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new CoWorkError({
          code: "tool/target-missing",
          message: `missing directory: ${checked.relative}`,
          userSafeMessage: "That folder does not exist.",
        });
      }
      throw error;
    }
    return dirents
      .filter((dirent) => dirent.name !== ".cowork-staging" && dirent.name !== ".cowork-backups" && dirent.name !== ".cowork-capsules")
      .map((dirent) => {
        let size = 0;
        try {
          const st = nodeFs.statSync(nodePath.join(checked.path, dirent.name));
          size = st.isFile() ? st.size : 0;
        } catch {
          size = 0;
        }
        return { name: dirent.name, isFile: dirent.isFile(), isDirectory: dirent.isDirectory(), size };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  ensureDirectory(operation: GrantOperation, target: string): string {
    const checked = this.check(operation, target);
    nodeFs.mkdirSync(checked.path, { recursive: true });
    return checked.path;
  }

  /** Re-verify immediately before an actual write (TOCTOU mitigation). */
  recheckBeforeWrite(operation: GrantOperation, target: string, expectedRealPath: string | null): CheckedPath {
    const checked = this.check(operation, target);
    if (expectedRealPath !== null) {
      const nowReal = nodeFs.existsSync(checked.path) ? nodeFs.realpathSync(checked.path) : checked.path;
      if (nowReal !== expectedRealPath) {
        throw new CoWorkError({
          code: "policy/path-escapes-root",
          message: `realpath changed between preview and write: ${checked.relative}`,
          userSafeMessage: "That file now resolves somewhere else than when it was previewed. The action was stopped.",
        });
      }
    }
    return checked;
  }
}

function decodeText(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString("utf8");
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString("utf16le");
  }
  return buffer.toString("utf8");
}

export function isProbablyTextFile(name: string): boolean {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return TEXT_EXTENSIONS.has(ext);
}

export const IGNORED_ENTRY_NAMES = new Set([
  ".cowork-staging",
  ".cowork-backups",
  ".cowork-capsules",
  ".git",
  "node_modules",
  ".DS_Store",
]);

