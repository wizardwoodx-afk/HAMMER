import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  canonicalizeAbsolute,
  isWithinRoot,
  MultiRootGuard,
  resolveWithinRoot,
  RootGuard,
  isInternalPath,
  defaultPathFs,
} from "@co-think/policy";

let root: string;
const isWin = process.platform === "win32";
const posix = (path: string): string => (isWin ? `C:${path}` : path);

beforeAll(() => {
  root = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-path-"));
  nodeFs.mkdirSync(nodePath.join(root, "sub"));
  nodeFs.writeFileSync(nodePath.join(root, "file.txt"), "hello");
});

afterAll(() => {
  nodeFs.rmSync(root, { recursive: true, force: true });
});

describe("canonicalizeAbsolute", () => {
  it("resolves dot segments", () => {
    expect(canonicalizeAbsolute(posix("/a/b/../c"))).toBe(canonicalizeAbsolute(posix("/a/c")));
    expect(canonicalizeAbsolute(posix("/a/./b//"))).toBe(canonicalizeAbsolute(posix("/a/b")));
  });

  it("rejects root-escaping dot segments", () => {
    expect(() => canonicalizeAbsolute(posix("/../etc"))).toThrow();
    expect(() => canonicalizeAbsolute(posix("/a/../../.."))).toThrow();
  });

  it("rejects relative paths and control characters", () => {
    expect(() => canonicalizeAbsolute("relative/path")).toThrow();
    expect(() => canonicalizeAbsolute(`${posix("/a")}\u0000b`)).toThrow();
    expect(() => canonicalizeAbsolute(`${posix("/a")}\u0001b`)).toThrow();
  });

  it("normalizes unicode to NFC", () => {
    const composed = canonicalizeAbsolute(posix("/caf\u00e9").normalize("NFC"));
    const decomposed = canonicalizeAbsolute(posix("/cafe\u0301"));
    expect(composed).toBe(decomposed);
  });
});

describe("containment", () => {
  it("accepts inside and rejects outside", () => {
    expect(isWithinRoot(root, nodePath.join(root, "sub", "x.txt"))).toBe(true);
    expect(isWithinRoot(root, nodePath.join(root))).toBe(true);
    expect(isWithinRoot(root, isWin ? "C:/definitely/not/granted" : "/etc/passwd")).toBe(false);
    expect(isWithinRoot(`${root}/a`, `${root}/ab`)).toBe(false);
  });

  it("resolveWithinRoot collapses traversal attempts", () => {
    const resolved = resolveWithinRoot(root, "sub/../file.txt");
    expect(resolved).toBe(canonicalizeAbsolute(nodePath.join(root, "file.txt")));
    expect(() => resolveWithinRoot(root, "sub/../../etc/passwd")).toThrow();
  });
});

describe("RootGuard symlink defense", () => {
  it("blocks symlink escape via realpath", () => {
    const outside = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-outside-"));
    nodeFs.writeFileSync(nodePath.join(outside, "secret.txt"), "secret");
    const linkPath = nodePath.join(root, "sub", "link");
    try {
      nodeFs.symlinkSync(outside, linkPath, "dir");
    } catch {
      nodeFs.rmSync(outside, { recursive: true, force: true });
      return;
    }
    const guard = new RootGuard(root, defaultPathFs);
    const target = nodePath.join(linkPath, "secret.txt");
    expect(() => guard.check(target)).toThrow();
    nodeFs.rmSync(linkPath);
    nodeFs.rmSync(outside, { recursive: true, force: true });
  });

  it("allows legitimate nested files", () => {
    const guard = new RootGuard(root, defaultPathFs);
    const checked = guard.check(nodePath.join(root, "file.txt"));
    expect(checked.path).toContain("file.txt");
  });
});

describe("MultiRootGuard", () => {
  it("picks the matching root", () => {
    const other = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-other-"));
    const guard = new MultiRootGuard([root, other], defaultPathFs);
    expect(guard.checkAny(nodePath.join(other, "x")).checked.root).toBe(canonicalizeAbsolute(other));
    expect(() => guard.checkAny(isWin ? "C:/definitely/not/granted" : "/definitely/not/granted")).toThrow();
    nodeFs.rmSync(other, { recursive: true, force: true });
  });
});

describe("internal directories", () => {
  it("marks staging and backup dirs internal", () => {
    expect(isInternalPath(nodePath.join(root, ".cowork-staging", "x.tmp"))).toBe(true);
    expect(isInternalPath(nodePath.join(root, ".cowork-backups", "b"))).toBe(true);
    expect(isInternalPath(nodePath.join(root, "normal.txt"))).toBe(false);
  });

  it("marks case variants internal (case-insensitive filesystems alias them)", () => {
    expect(isInternalPath(nodePath.join(root, ".COWORK-STAGING", "x.tmp"))).toBe(true);
    expect(isInternalPath(nodePath.join(root, ".Cowork-Backups", "b"))).toBe(true);
    expect(isInternalPath(nodePath.join(root, ".cowork-capsules", "c.zip"))).toBe(true);
  });
});
