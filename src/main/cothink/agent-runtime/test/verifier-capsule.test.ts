import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nowIso, type Capability } from "@co-think/contracts";
import { registerBuiltinChecks, VerifierRegistry, parseCsv, validateAgainstSchema } from "@co-think/agent-core";
import { buildZip, readZip, ZipFormatError, crc32 } from "@co-think/agent-core";

let root: string;

function capabilities(rootPath: string): Capability[] {
  return [
    {
      id: "cap-v",
      grantId: "grant-v",
      runId: "run-v",
      canonicalRoot: rootPath,
      operations: ["read", "list", "search"],
      issuedAt: nowIso(),
      expiresAt: null,
      contentHashBinding: null,
    },
  ];
}

beforeAll(() => {
  root = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "cothink-verify-"));
  nodeFs.writeFileSync(nodePath.join(root, "good.csv"), "id,amount\n1,10\n2,20\n");
  nodeFs.writeFileSync(nodePath.join(root, "broken.csv"), "id,amount\n1,10\n2,abc\n");
  nodeFs.writeFileSync(nodePath.join(root, "data.json"), JSON.stringify({ title: "t", body: "b" }));
});

afterAll(() => {
  nodeFs.rmSync(root, { recursive: true, force: true });
});

function registry(): VerifierRegistry {
  const verifier = new VerifierRegistry();
  registerBuiltinChecks(verifier);
  return verifier;
}

describe("verifier registry (CW-013)", () => {
  it("fails a fake-success when the artifact does not exist", async () => {
    const verifier = registry();
    const result = await verifier.run({ kind: "file-exists", artifactId: "art-ghost" }, {
      capabilities: capabilities(root),
      artifacts: [],
      now: nowIso(),
      signal: new AbortController().signal,
    });
    expect(result.passed).toBe(false);
    expect(result.detail).toContain("not registered");
  });

  it("content-hash check passes for the real file and fails after edit", async () => {
    const verifier = registry();
    const filePath = nodePath.join(root, "good.csv");
    const hash = `sha256:${(await import("@co-think/contracts")).sha256HexUtf8(nodeFs.readFileSync(filePath, "utf8"))}`;
    const artifacts = [{ artifactId: "art-1", pathOrUri: filePath, contentHash: hash, bytes: 21 }];
    const ctx = { capabilities: capabilities(root), artifacts, now: nowIso(), signal: new AbortController().signal };
    const pass = await verifier.run({ kind: "content-hash", artifactId: "art-1", sha256: hash }, ctx);
    expect(pass.passed).toBe(true);
    const fail = await verifier.run({ kind: "content-hash", artifactId: "art-1", sha256: "sha256:" + "0".repeat(64) }, ctx);
    expect(fail.passed).toBe(false);
  });

  it("table-constraints rejects a non-numeric amount column", async () => {
    const verifier = registry();
    const broken = nodePath.join(root, "broken.csv");
    const result = await verifier.run(
      { kind: "table-constraints", artifactId: "art-2", constraintsId: "csv-invoices" },
      { capabilities: capabilities(root), artifacts: [{ artifactId: "art-2", pathOrUri: broken, contentHash: "sha256:x", bytes: 18 }], now: nowIso(), signal: new AbortController().signal },
    );
    expect(result.passed).toBe(false);
    expect(result.detail).toContain("not numeric");
  });

  it("json-schema check validates documents", async () => {
    const verifier = registry();
    const result = await verifier.run(
      { kind: "json-schema", artifactId: "art-3", schemaId: "draft-note" },
      { capabilities: capabilities(root), artifacts: [{ artifactId: "art-3", pathOrUri: nodePath.join(root, "data.json"), contentHash: "sha256:x", bytes: 30 }], now: nowIso(), signal: new AbortController().signal },
    );
    expect(result.passed).toBe(true);
  });

  it("human-review defers rather than fabricates a pass", async () => {
    const verifier = registry();
    const result = await verifier.run({ kind: "human-review", prompt: "is this good?" }, {
      capabilities: [],
      artifacts: [],
      now: nowIso(),
      signal: new AbortController().signal,
    });
    expect(result.passed).toBe(false);
    expect(result.deferred).toBe(true);
  });

  it("remote-state is labeled not-independently-verifiable", async () => {
    const verifier = registry();
    const result = await verifier.run({ kind: "remote-state", connectorId: "c", recordId: "r" }, {
      capabilities: [],
      artifacts: [],
      now: nowIso(),
      signal: new AbortController().signal,
    });
    expect(result.detail).toContain("not independently verified");
  });
});

describe("csv and schema helpers", () => {
  it("parses quoted csv with embedded commas", () => {
    const parsed = parseCsv('a,b\n"x,1","2"\n"3",4');
    expect(parsed.headers).toEqual(["a", "b"]);
    expect(parsed.rows[0]).toEqual(["x,1", "2"]);
    expect(parsed.rows.length).toBe(2);
  });

  it("mini schema validator checks types, required, bounds", () => {
    const schema = {
      type: "object" as const,
      properties: {
        name: { type: "string" as const, minLength: 2 },
        count: { type: "number" as const, minimum: 0 },
      },
      required: ["name"],
    };
    expect(validateAgainstSchema({ name: "abc", count: 1 }, schema, "$").valid).toBe(true);
    expect(validateAgainstSchema({ count: -1 }, schema, "$").valid).toBe(false);
    expect(validateAgainstSchema({ name: "a" }, schema, "$").valid).toBe(false);
    expect(validateAgainstSchema("nope", schema, "$").valid).toBe(false);
  });
});

describe("zip container + capsule guards (CW-017)", () => {
  it("round-trips entries with correct CRCs", () => {
    const payload = new TextEncoder().encode("hello capsule");
    const zip = buildZip([{ name: "a/manifest.json", data: payload }, { name: "a/data.bin", data: new Uint8Array([1, 2, 3]) }], new Date());
    const entries = readZip(zip.bytes);
    expect(entries.length).toBe(2);
    expect(entries.every((entry) => entry.crcOk)).toBe(true);
    expect(new TextDecoder().decode(entries[0]!.data)).toBe("hello capsule");
  });

  it("rejects traversal entry names", () => {
    expect(() => buildZip([{ name: "../escape.txt", data: new Uint8Array([1]) }], new Date())).toThrow(ZipFormatError);
    expect(() => buildZip([{ name: "/absolute.txt", data: new Uint8Array([1]) }], new Date())).toThrow(ZipFormatError);
    expect(() => buildZip([{ name: "a\\b.txt", data: new Uint8Array([1]) }], new Date())).toThrow(ZipFormatError);
  });

  it("rejects duplicate entry names", () => {
    const data = new Uint8Array([1]);
    expect(() => buildZip([{ name: "dup.txt", data }, { name: "dup.txt", data }], new Date())).toThrow(ZipFormatError);
  });

  it("crc mismatch is detectable on read", () => {
    const payload = new Uint8Array([9, 9, 9]);
    const zip = buildZip([{ name: "x.txt", data: payload }], new Date());
    // flip one payload byte after the local header
    const corrupted = new Uint8Array(zip.bytes);
    const headerSkip = 30 + 5; // local header + name "x.txt"
    corrupted[headerSkip] = 8;
    const entries = readZip(corrupted);
    expect(entries[0]!.crcOk).toBe(false);
  });

  it("crc32 matches the known vector", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});
