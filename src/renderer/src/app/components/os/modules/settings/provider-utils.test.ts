import { describe, expect, it } from "vitest";
import {
  isBuiltInProvider,
  isLocalEndpoint,
  keyStateLabel,
  keyStateLabelFor,
  parseModelIds,
  providerNeedsKey,
  providerStatus,
  providerStatusWithBuiltIn,
  providerUsable,
  providerUsableWithBuiltIn,
} from "./provider-utils";

const local = { kind: "compatible" as const, baseUrl: "http://127.0.0.1:11434/v1" };
const hosted = { kind: "compatible" as const, baseUrl: "https://api.groq.com/openai/v1" };

describe("isLocalEndpoint", () => {
  it("recognises loopback and private hosts", () => {
    expect(isLocalEndpoint("http://127.0.0.1:11434/v1")).toBe(true);
    expect(isLocalEndpoint("http://localhost:1234/v1")).toBe(true);
    expect(isLocalEndpoint("http://192.168.1.20:8000/v1")).toBe(true);
    expect(isLocalEndpoint("http://host.docker.internal:8000/v1")).toBe(true);
  });

  it("rejects public hosts and empty values", () => {
    expect(isLocalEndpoint("https://api.deepseek.com/v1")).toBe(false);
    expect(isLocalEndpoint("https://openrouter.ai/api/v1")).toBe(false);
    expect(isLocalEndpoint("")).toBe(false);
    expect(isLocalEndpoint(undefined)).toBe(false);
  });
});

describe("providerNeedsKey", () => {
  it("does not require a key for a compatible local endpoint", () => {
    expect(providerNeedsKey(local)).toBe(false);
  });

  it("requires a key for hosted providers, whatever the API shape", () => {
    expect(providerNeedsKey(hosted)).toBe(true);
    expect(providerNeedsKey({ kind: "anthropic", baseUrl: "https://api.anthropic.com" })).toBe(true);
    expect(providerNeedsKey({ kind: "openai", baseUrl: undefined })).toBe(true);
  });
});

describe("providerUsable", () => {
  it("counts an enabled keyless local provider as usable", () => {
    expect(providerUsable({ ...local, enabled: true, hasKey: false })).toBe(true);
    expect(providerStatus({ ...local, enabled: true, hasKey: false })).toBe("connected");
  });

  it("still requires a key for hosted providers", () => {
    expect(providerUsable({ ...hosted, enabled: true, hasKey: false })).toBe(false);
    expect(providerStatus({ ...hosted, enabled: true, hasKey: false })).toBe("disconnected");
    expect(providerUsable({ ...hosted, enabled: true, hasKey: true })).toBe(true);
  });

  it("does not count a disabled provider", () => {
    expect(providerUsable({ ...local, enabled: false, hasKey: false })).toBe(false);
  });
});

describe("keyStateLabel", () => {
  it("is honest about sealed, missing and unnecessary keys", () => {
    expect(keyStateLabel({ ...local, hasKey: true })).toBe("Sealed");
    expect(keyStateLabel({ ...local, hasKey: false })).toBe("Not required");
    expect(keyStateLabel({ ...hosted, hasKey: false })).toBe("Missing");
  });
});

describe("parseModelIds", () => {
  it("splits on commas and newlines, trims and dedupes", () => {
    expect(parseModelIds(" a, b\nc ,, a ")).toEqual(["a", "b", "c"]);
    expect(parseModelIds("")).toEqual([]);
  });
});

describe("built-in provider awareness", () => {
  const shipped = { ...hosted, id: "shipped", enabled: true, hasKey: false };

  it("recognises the shipped provider by id", () => {
    expect(isBuiltInProvider(shipped, "shipped")).toBe(true);
    expect(isBuiltInProvider(shipped, "other")).toBe(false);
    expect(isBuiltInProvider(shipped, undefined)).toBe(false);
  });

  it("reads the shipped provider as usable without a key", () => {
    expect(providerUsable(shipped)).toBe(false);
    expect(providerUsableWithBuiltIn(shipped, "shipped")).toBe(true);
    expect(providerStatusWithBuiltIn(shipped, "shipped")).toBe("connected");
    /* still no key for any other hosted provider */
    expect(providerStatusWithBuiltIn(shipped, "other")).toBe("disconnected");
    /* a disabled shipped provider is not usable either */
    expect(providerUsableWithBuiltIn({ ...shipped, enabled: false }, "shipped")).toBe(false);
  });

  it("names built-in access instead of a missing key", () => {
    expect(keyStateLabelFor(shipped, "shipped")).toBe("Built-in");
    expect(keyStateLabelFor({ ...shipped, hasKey: true }, "shipped")).toBe("Sealed");
    expect(keyStateLabelFor(shipped, "other")).toBe("Missing");
  });
});
