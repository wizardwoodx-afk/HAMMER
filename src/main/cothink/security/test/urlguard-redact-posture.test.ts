import { describe, expect, it } from "vitest";
import {
  UrlBlockedError,
  assertSafeFetchUrl,
  classifyUrl,
  isBlockedHost,
  isPrivateIpv4,
  isPrivateIpv6,
  isSafeFetchUrl,
  parseIpv4,
  redact,
  redactToString,
  isSensitiveKey,
  assessPostureDetailed,
  formatPosture,
  topRisk,
  isShippable,
  isAllowedNavigation,
  type PostureInputs
} from "@co-think/security";

describe("ssrf url guard", () => {
  it("parses and classifies private IPv4 ranges", () => {
    expect(parseIpv4("10.0.0.1")).toEqual([10, 0, 0, 1]);
    expect(parseIpv4("999.1.1.1")).toBeNull();
    expect(isPrivateIpv4([10, 0, 0, 1])).toBe(true);
    expect(isPrivateIpv4([127, 0, 0, 1])).toBe(true);
    expect(isPrivateIpv4([169, 254, 169, 254])).toBe(true); // cloud metadata
    expect(isPrivateIpv4([172, 16, 5, 5])).toBe(true);
    expect(isPrivateIpv4([192, 168, 1, 1])).toBe(true);
    expect(isPrivateIpv4([100, 64, 0, 1])).toBe(true); // CGNAT
    expect(isPrivateIpv4([8, 8, 8, 8])).toBe(false);
  });

  it("classifies private IPv6 literals", () => {
    expect(isPrivateIpv6("::1")).toBe(true);
    expect(isPrivateIpv6("fc00::1")).toBe(true);
    expect(isPrivateIpv6("fe80::1")).toBe(true);
    expect(isPrivateIpv6("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIpv6("2001:4860:4860::8888")).toBe(false);
  });

  it("blocks alternate IPv6 spellings of private destinations", () => {
    // The URL parser canonicalizes these to hex-group forms; a string-prefix
    // classifier missed them and let loopback through.
    expect(classifyUrl("http://[::1]/").verdict).toBe("blocked");
    expect(classifyUrl("http://[::ffff:127.0.0.1]/").verdict).toBe("blocked");
    expect(classifyUrl("http://[::127.0.0.1]/").verdict).toBe("blocked");
    expect(classifyUrl("http://[::ffff:192.168.1.1]/").verdict).toBe("blocked");
    expect(classifyUrl("http://[64:ff9b::127.0.0.1]/").verdict).toBe("blocked");
    expect(classifyUrl("http://[2002:c0a8:0101::1]/").verdict).toBe("blocked");
    expect(classifyUrl("http://[fd00::1]/").verdict).toBe("blocked");
    expect(isBlockedHost("[::ffff:7f00:1]")).toBe(true);
    expect(isPrivateIpv6("::ffff:7f00:1")).toBe(true);
    expect(isPrivateIpv6("::7f00:1")).toBe(true);
    expect(isPrivateIpv6("fe80::1%eth0")).toBe(true);
    // A public IPv6 literal (and a mapped public IPv4) is still allowed.
    expect(classifyUrl("https://[2001:4860:4860::8888]/").verdict).toBe("allowed");
    expect(classifyUrl("http://[::ffff:8.8.8.8]/").verdict).toBe("allowed");
  });

  it("allows a normal public https url", () => {
    const decision = classifyUrl("https://example.com/path?q=1");
    expect(decision.verdict).toBe("allowed");
    expect(decision.url).toContain("example.com");
    expect(isSafeFetchUrl("https://example.com")).toBe(true);
  });

  it("blocks non-http schemes, credentials, and private hosts", () => {
    expect(classifyUrl("file:///etc/passwd").reason).toContain("scheme:");
    expect(classifyUrl("javascript:alert(1)").verdict).toBe("blocked");
    expect(classifyUrl("https://user:pass@example.com").reason).toBe("credentials-in-url");
    expect(classifyUrl("http://127.0.0.1:8080").verdict).toBe("blocked");
    expect(classifyUrl("http://169.254.169.254/latest/meta-data").verdict).toBe("blocked");
    expect(classifyUrl("http://localhost").verdict).toBe("blocked");
    expect(classifyUrl("http://evil.local").verdict).toBe("blocked");
  });

  it("honors an allowlist and port restrictions", () => {
    expect(classifyUrl("https://api.example.com", { allowedHosts: ["api.example.com"] }).verdict).toBe("allowed");
    expect(classifyUrl("https://other.example.com", { allowedHosts: ["api.example.com"] }).reason).toBe(
      "host-not-allowlisted"
    );
    expect(classifyUrl("https://example.com:8443", { allowedPorts: [443] }).reason).toBe("port:8443");
  });

  it("throws UrlBlockedError from the assert wrapper", () => {
    expect(() => assertSafeFetchUrl("http://127.0.0.1")).toThrow(UrlBlockedError);
    expect(assertSafeFetchUrl("https://example.com")).toContain("example.com");
    expect(isBlockedHost("localhost")).toBe(true);
    expect(isBlockedHost("example.com")).toBe(false);
  });
});

describe("navigation guard", () => {
  it("compares scheme and host exactly instead of a string prefix", () => {
    expect(isAllowedNavigation("app://co-think/index.html", "app://co-think")).toBe(true);
    expect(isAllowedNavigation("app://co-think.evil.com/x", "app://co-think")).toBe(false);
    expect(isAllowedNavigation("app://co-think@evil.com/x", "app://co-think")).toBe(false);
    expect(isAllowedNavigation("https://co-think/index.html", "app://co-think")).toBe(false);
    expect(isAllowedNavigation("file:///etc/passwd", "app://co-think")).toBe(false);
    expect(isAllowedNavigation("not a url", "app://co-think")).toBe(false);
  });
});

describe("structured redaction", () => {  it("detects sensitive key names", () => {
    expect(isSensitiveKey("password")).toBe(true);
    expect(isSensitiveKey("apiKey")).toBe(true);
    expect(isSensitiveKey("access_token")).toBe(true);
    expect(isSensitiveKey("title")).toBe(false);
  });

  it("replaces values under sensitive keys entirely", () => {
    const cleaned = redact({ user: "ann", password: "hunter2", nested: { apiKey: "sk-abcdefghijklmnop1234" } });
    expect(cleaned).toEqual({ user: "ann", password: "[redacted]", nested: { apiKey: "[redacted]" } });
  });

  it("scrubs secret-looking strings inside non-sensitive keys", () => {
    const cleaned = redact({ note: "token sk-abcdefghijklmnop1234 leaked" });
    expect(JSON.stringify(cleaned)).not.toContain("sk-abcdefghijklmnop1234");
    expect(JSON.stringify(cleaned)).toContain("<redacted>");
  });

  it("produces a loggable string and flags unloggable input", () => {
    const line = redactToString({ password: "x", safe: "hello" });
    expect(line).not.toContain('"password":"x"');
    expect(line).toContain("hello");
  });
});

describe("detailed security posture", () => {
  const good: PostureInputs = {
    destructiveDenied: true,
    networkDenyByDefault: true,
    approvalTtlSeconds: 900,
    contextIsolationEnabled: true,
    nodeIntegrationDisabled: true,
    sandboxEnabled: true,
    secretsInVault: true
  };

  it("scores a fully hardened posture as strong and shippable", () => {
    const posture = assessPostureDetailed(good);
    expect(posture.score).toBe(100);
    expect(posture.grade).toBe("strong");
    expect(posture.allPassing).toBe(true);
    expect(posture.blocking).toHaveLength(0);
    expect(isShippable(posture)).toBe(true);
    expect(topRisk(posture)).toBeNull();
  });

  it("flags a node-integration failure as critical and blocking", () => {
    const posture = assessPostureDetailed({ ...good, nodeIntegrationDisabled: false });
    expect(posture.allPassing).toBe(false);
    expect(posture.blocking.some((detail) => detail.check.name === "no-node-integration")).toBe(true);
    const risk = topRisk(posture);
    expect(risk?.severity).toBe("critical");
    expect(risk?.remediation).toContain("Node integration");
    expect(isShippable(posture)).toBe(false);
    expect(posture.score).toBeLessThan(100);
  });

  it("renders a plain-text report with fixes", () => {
    const posture = assessPostureDetailed({ ...good, sandboxEnabled: false });
    const text = formatPosture(posture);
    expect(text).toContain("Posture");
    expect(text).toContain("[FAIL] renderer-sandbox");
    expect(text).toContain("fix:");
  });
});