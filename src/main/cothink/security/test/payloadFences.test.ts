import { describe, expect, it } from "vitest";
import {
  FENCE_RULES,
  FenceWall,
  evaluateFence,
  fenceDiagnostics,
  fenceRulesFor,
  fencedCapabilities,
  gateCall,
  hostOf,
  isMetadataEndpoint,
  matchesFenceRule,
  type FenceCall,
} from "@co-think/security";

function call(tool: string, args: Record<string, string>): FenceCall {
  return { tool, args, session: "test-session" };
}

describe("capability fences", () => {
  it("declares sixteen capabilities with three rules each", () => {
    expect(fencedCapabilities()).toHaveLength(16);
    expect(FENCE_RULES).toHaveLength(48);
    for (const capability of fencedCapabilities()) {
      expect(fenceRulesFor(capability)).toHaveLength(3);
    }
    const diagnostics = fenceDiagnostics();
    expect(diagnostics).toHaveLength(16);
    expect(diagnostics.every((entry) => entry.ready)).toBe(true);
    expect(diagnostics.every((entry) => entry.denyRules > 0)).toBe(true);
  });

  it("never fires on prose that merely mentions a capability", () => {
    const prose = call("notes.write", { note: "update the PATH variable docs; see ../README and run this command" });
    const decision = gateCall(prose, 1);
    expect(decision.effect).toBe("allow");
    expect(decision.fenceId).toBe("gate");
    expect(decision.rule).toBeNull();
  });

  it("denies path traversal in filesystem-shaped calls, including encoded forms", () => {
    const plain = call("fs.read", { path: "../../etc/passwd" });
    expect(evaluateFence("filesystem", plain, 1).rule).toBe("path traversal");
    expect(gateCall(plain, 1).effect).toBe("deny");
    const encoded = call("fs.read", { path: "%2e%2e%2fetc%2fshadow" });
    expect(matchesFenceRule("filesystem", "path traversal", encoded)).toBe(true);
  });

  it("confirms dotfile writes instead of denying them", () => {
    const decision = evaluateFence("filesystem", call("file.write", { path: "/workspace/.config/settings.json" }), 1);
    expect(decision.effect).toBe("confirm");
    expect(decision.rule).toBe("dotfile write");
  });

  it("denies metadata endpoints and private hosts through the url guard", () => {
    const metadata = evaluateFence("network", call("web.fetch", { url: "http://169.254.169.254/latest/meta-data" }), 1);
    expect(metadata.effect).toBe("deny");
    expect(metadata.rule).toBe("metadata endpoint");
    const privateHost = evaluateFence("network", call("web.fetch", { url: "http://127.0.0.1:8080/admin" }), 1);
    expect(privateHost.effect).toBe("deny");
    expect(privateHost.rule).toBe("unlisted host");
    expect(isMetadataEndpoint("http://169.254.169.254/")).toBe(true);
    expect(isMetadataEndpoint("https://example.com")).toBe(false);
    expect(hostOf("https://Example.COM/x")).toBe("example.com");
  });

  it("confirms cleartext transport", () => {
    const decision = evaluateFence("network", call("web.fetch", { url: "http://example.com/page" }), 1);
    expect(decision.effect).toBe("confirm");
    expect(decision.rule).toBe("cleartext scheme");
  });

  it("denies shell metacharacters and confirms a pathless program", () => {
    const chained = evaluateFence("shell", call("shell.exec", { command: "rm -rf / && echo done" }), 1);
    expect(chained.effect).toBe("deny");
    expect(chained.rule).toBe("shell metachars");
    const pathless = evaluateFence("shell", call("shell.exec", { command: "git" }), 1);
    expect(pathless.effect).toBe("confirm");
    expect(pathless.rule).toBe("pathless exec");
  });

  it("denies secret-bearing clipboard writes", () => {
    const decision = evaluateFence("clipboard", call("clipboard.write", { text: "sk-abcdefghijklmnopqrstuvwx" }), 1);
    expect(decision.effect).toBe("deny");
    expect(decision.rule).toBe("secret paste");
  });

  it("evaluates only capabilities that own the call", () => {
    const payments = call("payments.charge", { amount: "10" });
    expect(evaluateFence("payments", payments, 1).effect).toBe("deny");
    expect(evaluateFence("filesystem", payments, 1).effect).toBe("allow");
    expect(gateCall(payments, 1).fenceId).toBe("payments");
  });

  it("keeps deterministic counters in the fence wall", () => {
    const wall = new FenceWall();
    wall.guard({ ...call("fs.read", { path: "../x" }), at: 1 });
    wall.guard({ ...call("web.fetch", { url: "https://example.com" }), at: 2 });
    wall.guard({ ...call("web.fetch", { url: "http://example.com" }), at: 3 });
    const stats = wall.stats();
    expect(stats.allowed).toBe(1);
    expect(stats.confirmed).toBe(1);
    expect(stats.denied).toBe(1);
    expect(stats.byCapability.filesystem).toBe(1);
    wall.reset();
    expect(wall.stats().denied).toBe(0);
  });
});
