import { describe, expect, it } from "vitest";
import {
  canonicalJsonString,
  contentHashOfUtf8,
  digestEquals,
  digestOfJson,
  idempotencyKey,
  sha256HexUtf8,
  actionFingerprint,
  normalizeArgs,
  computeActionDigest,
} from "@co-think/contracts";

describe("canonical JSON", () => {
  it("sorts object keys deterministically", () => {
    expect(canonicalJsonString({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalJsonString({ z: { c: 1, a: [2, 1] } })).toBe('{"z":{"a":[2,1],"c":1}}');
  });

  it("omits undefined object values but keeps array nulls", () => {
    expect(canonicalJsonString({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalJsonString([undefined, 1])).toBe("[null,1]");
  });

  it("rejects non-JSON-safe values", () => {
    expect(() => canonicalJsonString(BigInt(1))).toThrow();
    expect(() => canonicalJsonString(NaN)).toThrow();
    expect(() => canonicalJsonString(() => 1)).toThrow();
    expect(() => canonicalJsonString(new Map())).toThrow();
  });

  it("normalizes -0 to 0", () => {
    expect(canonicalJsonString({ x: -0 })).toBe('{"x":0}');
  });

  it("is stable across key insertion order", () => {
    const first = digestOfJson({ a: 1, b: { c: 2, d: 3 } });
    const second = digestOfJson({ b: { d: 3, c: 2 }, a: 1 });
    expect(first).toBe(second);
  });
});

describe("sha256", () => {
  it("matches known vectors", () => {
    expect(sha256HexUtf8("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256HexUtf8("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256HexUtf8("The quick brown fox jumps over the lazy dog")).toBe(
      "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592",
    );
    // >64 byte input (multi-block); vector computed with node:crypto
    expect(sha256HexUtf8("a".repeat(1000))).toBe("41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
  });

  it("content hashes are prefixed and stable", () => {
    const hash = contentHashOfUtf8("hello");
    expect(hash.startsWith("sha256:")).toBe(true);
    expect(hash).toBe(contentHashOfUtf8("hello"));
    expect(hash).not.toBe(contentHashOfUtf8("hellO"));
  });
});

describe("digest helpers", () => {
  it("constant-time equality", () => {
    expect(digestEquals("sha256:aaaa", "sha256:aaaa")).toBe(true);
    expect(digestEquals("sha256:aaaa", "sha256:bbbb")).toBe(false);
    expect(digestEquals("sha256:aaaa", "sha256:aaa")).toBe(false);
  });

  it("idempotency keys bind run, step, and digest", () => {
    const first = idempotencyKey("run-1", "step-1", "sha256:aa");
    expect(first).toBe(idempotencyKey("run-1", "step-1", "sha256:aa"));
    expect(first).not.toBe(idempotencyKey("run-2", "step-1", "sha256:aa"));
    expect(first).not.toBe(idempotencyKey("run-1", "step-2", "sha256:aa"));
  });

  it("action fingerprints ignore wording but include error class", () => {
    const base = actionFingerprint({ toolId: "fs.edit", targetIds: ["/a/b"], argumentDigest: "d1" });
    expect(actionFingerprint({ toolId: "fs.edit", targetIds: ["/a/b"], argumentDigest: "d1" })).toBe(base);
    expect(actionFingerprint({ toolId: "fs.edit", targetIds: ["/a/b"], argumentDigest: "d1", errorClass: "policy" })).not.toBe(base);
    // target order does not matter
    expect(actionFingerprint({ toolId: "fs.move", targetIds: ["/b", "/a"], argumentDigest: "d" })).toBe(
      actionFingerprint({ toolId: "fs.move", targetIds: ["/a", "/b"], argumentDigest: "d" }),
    );
  });
});

describe("action digests", () => {
  it("normalizeArgs drops null/undefined and sorts keys", () => {
    expect(normalizeArgs({ b: 2, a: 1, z: null, y: undefined })).toEqual({ a: 1, b: 2 });
    expect(normalizeArgs({ inner: { b: 1, a: 2 } })).toEqual({ inner: { a: 2, b: 1 } });
  });

  it("digest changes when the payload changes", () => {
    const base = { runId: "r", stepId: "s", toolId: "fs.edit", schemaVersion: 1, args: { path: "/w/f.md", content: "x" }, targets: [] };
    const changed = { ...base, args: { path: "/w/f.md", content: "y" } };
    expect(computeActionDigest(base as never)).not.toBe(computeActionDigest(changed as never));
    // key order does not change the digest
    const reordered = { ...base, args: { content: "x", path: "/w/f.md" } };
    expect(computeActionDigest(base as never)).toBe(computeActionDigest(reordered as never));
  });
});
