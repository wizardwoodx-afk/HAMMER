import { describe, expect, it } from "vitest";
import {
  sanitizeMarkdownToTokens,
  extractSafeLinks,
  scrubSecrets,
  containsSecret,
  guardUnknownJson,
  sanitizeStructured,
  buildCsp,
  maskPathForDisplay,
  ActionThrottle,
  EventChainWitness,
  assertDigestBinding,
  ApiKeyManager,
  fingerprintKey,
} from "@co-think/security";
import { DigestBindError } from "@co-think/security";
import { MemorySecretsVault } from "@co-think/contracts";

describe("input guards", () => {
  it("accepts reasonable payloads", () => {
    expect(() => guardUnknownJson({ a: 1, b: "text", c: [1, 2, 3], d: true, e: null })).not.toThrow();
    expect(() => guardUnknownJson("plain string")).not.toThrow();
  });

  it("rejects control characters in strings", () => {
    expect(() => guardUnknownJson({ a: "bad\u0000key" })).toThrow();
  });

  it("rejects excessive depth", () => {
    let deep: unknown = { value: 1 };
    for (let i = 0; i < 20; i += 1) {
      deep = { nested: deep };
    }
    expect(() => guardUnknownJson(deep)).toThrow();
  });

  it("rejects functions and symbols", () => {
    expect(() => guardUnknownJson({ fn: () => 1 })).toThrow();
  });
});

describe("prototype pollution defense", () => {
  it("strips dangerous keys", () => {
    const cleaned = sanitizeStructured({ __proto__: 1, safe: "yes", nested: { constructor: 1, deep: 2 } });
    expect(cleaned).toEqual({ safe: "yes", nested: { deep: 2 } });
  });
});

describe("markdown sanitizer", () => {
  it("converts a strict subset to tokens and strips html", () => {
    const tokens = sanitizeMarkdownToTokens("# Title\n\nHello <script>alert(1)</script> **world**\n\n```js\ncode()\n```");
    expect(tokens.some((token) => token.kind === "heading" && token.text === "Title")).toBe(true);
    expect(tokens.some((token) => token.kind === "codeblock")).toBe(true);
    const joined = tokens.map((token) => token.text).join(" ");
    expect(joined).not.toContain("<script>");
    expect(joined).not.toContain("alert(1)");
  });

  it("extracts only http(s) links", () => {
    const links = extractSafeLinks("see [docs](https://example.com/x) and [bad](javascript:alert(1))");
    expect(links.length).toBe(1);
    expect(links[0]!.href).toBe("https://example.com/x");
  });
});

describe("secret scrubbing", () => {
  it("scrubs known key formats", () => {
    const dirty = "token sk-abcdefghijklmnop1234 and ghp_abcdefghijklmnopqrst plus a JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N65IxlGOi0m_1S0dxKEOqU";
    const clean = scrubSecrets(dirty);
    expect(clean).not.toContain("sk-abcdefghijklmnop1234");
    expect(clean).not.toContain("ghp_");
    expect(clean).toContain("<redacted>");
    expect(containsSecret(dirty)).toBe(true);
    expect(containsSecret("perfectly clean text")).toBe(false);
  });
});

describe("CSP builder", () => {
  it("produces a locked-down policy by default", () => {
    const csp = buildCsp();
    expect(csp.header).toContain("default-src 'self' app://co-think");
    expect(csp.header).toContain("object-src 'none'");
    expect(csp.header).not.toContain("unsafe-eval");
    expect(csp.header).not.toContain("*");
  });

  it("refuses banned source tokens", () => {
    const csp = buildCsp({ allowedConnectHosts: ["*", "evil.example.com"] });
    expect(csp.header).not.toMatch(/connect-src[^;]*\*/);
    expect(csp.header).toContain("evil.example.com");
  });
});

describe("threat-model guards", () => {
  it("path masking hides tree structure", () => {
    expect(maskPathForDisplay("/Users/secret/projects/deep/notes/todo.md")).toBe("…/notes/todo.md");
  });

  it("throttle permits within budget and blocks bursts", () => {
    const throttle = new ActionThrottle(5);
    for (let i = 0; i < 5; i += 1) {
      expect(() => throttle.permit("run-1")).not.toThrow();
    }
    expect(() => throttle.permit("run-1")).toThrow();
  });

  it("chain witness detects sequence breaks", () => {
    const witness = new EventChainWitness("run-1");
    witness.observe({ seq: 0, type: "run.created", payloadJson: "{}", eventId: "e-0" });
    expect(() => witness.observe({ seq: 2, type: "user.message", payloadJson: "{}", eventId: "e-2" })).toThrow();
  });

  it("digest binding rejects mismatches", () => {
    assertDigestBinding({ actionDigest: "sha256:aa", actionId: "act-1", decision: "approved" }, { actionId: "act-1", digest: "sha256:aa" });
    expect(() =>
      assertDigestBinding({ actionDigest: "sha256:aa", actionId: "act-1", decision: "approved" }, { actionId: "act-1", digest: "sha256:bb" }),
    ).toThrow(DigestBindError);
    expect(() =>
      assertDigestBinding({ actionDigest: "sha256:aa", actionId: "act-1", decision: "rejected" }, { actionId: "act-1", digest: "sha256:aa" }),
    ).toThrow(DigestBindError);
  });
});

describe("api key manager", () => {
  it("validates key formats without exposing them", () => {
    expect(ApiKeyManager.validateFormat("anthropic", "sk-ant-api03-abcdefghijklmnopqrstuvwx").ok).toBe(true);
    expect(ApiKeyManager.validateFormat("anthropic", "not-a-key").ok).toBe(false);
    expect(ApiKeyManager.validateFormat("openai", "sk-proj-abcdefghijklmnopqrstuvwx").ok).toBe(true);
  });

  it("rotates keys keeping only fingerprints of the old", async () => {
    const vault = new MemorySecretsVault();
    await vault.set("provider:test", "sk-old-key-material-123456");
    const manager = new ApiKeyManager(vault);
    const record = await manager.rotate("provider:test", "sk-new-key-material-789012");
    expect(record.previousKeyFingerprint).toBe(fingerprintKey("sk-old-key-material-123456"));
    expect(await manager.activeKey("provider:test")).toBe("sk-new-key-material-789012");
    const status = await manager.status("provider:test");
    expect(status.present).toBe(true);
    expect(status.fingerprint).not.toContain("sk-new");
  });
});
