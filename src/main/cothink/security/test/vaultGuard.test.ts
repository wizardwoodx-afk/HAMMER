import { describe, expect, it } from "vitest";
import {
  VAULT_GUARDS,
  VaultGuardError,
  VaultRotationLedger,
  OutboundSweep,
  checkVaultHygiene,
  containsSecretMaterial,
  luhnValid,
  redactOutbound,
  rotationDaysLeft,
  rotationOverdue,
  scanByCategory,
  scanVaultGuard,
  shouldHoldOutbound,
  sweepOutbound,
  vaultGuardDiagnostics,
  worstLeak,
  type VaultCategory,
} from "@co-think/security";

const API_KEY = "sk-abcdefghijklmnopqrstuvwx";
const DATABASE_URL = "postgres://app:hunter2@db.example.com:5432/main";

describe("vault guards", () => {
  it("declares sixteen distinct categories with shapes and rotation policies", () => {
    expect(VAULT_GUARDS).toHaveLength(16);
    expect(new Set(VAULT_GUARDS.map((guard) => guard.category)).size).toBe(16);
    for (const guard of VAULT_GUARDS) {
      expect(guard.shapes.length).toBeGreaterThan(0);
      expect(guard.rotation.cadenceDays).toBeGreaterThan(0);
    }
    expect(vaultGuardDiagnostics().every((entry) => entry.ready)).toBe(true);
  });

  it("detects an api key without echoing it", () => {
    const report = scanByCategory("api-key", `config carries ${API_KEY} here`, 1_000);
    expect(report.severity).toBe("severe");
    expect(report.findings.length).toBeGreaterThan(0);
    for (const finding of report.findings) {
      expect(finding.excerpt).not.toContain(API_KEY);
      expect(finding.excerpt).toContain("[masked]");
    }
    expect(report.redactedText).not.toContain(API_KEY);
    expect(report.redactedText).toContain("[REDACTED:API-KEY]");
  });

  it("detects private key envelopes and credentialed database urls", () => {
    const key = scanByCategory("private-key", "-----BEGIN RSA PRIVATE KEY-----\nMIIE...", 2);
    expect(key.severity).toBe("severe");
    const db = scanByCategory("database-url", `connect to ${DATABASE_URL}`, 3);
    expect(db.severity).toBe("severe");
    expect(db.redactedText).not.toContain("hunter2");
  });

  it("validates card numbers with the luhn check", () => {
    expect(luhnValid("4242 4242 4242 4242")).toBe(true);
    expect(luhnValid("4242 4242 4242 4241")).toBe(false);
    expect(luhnValid("1234")).toBe(false);
    const report = scanByCategory("payment-token", "card 4242 4242 4242 4242", 4);
    expect(report.findings.some((finding) => finding.label === "card number")).toBe(true);
  });

  it("sweeps every guard and holds severe leaks", () => {
    const reports = sweepOutbound(`auth: Bearer abcdefghijklmnop1234 and key ${API_KEY}`, 5);
    expect(reports).toHaveLength(16);
    const worst = worstLeak(reports);
    expect(worst).not.toBeNull();
    expect(shouldHoldOutbound(reports)).toBe(true);
    expect(worstLeak(sweepOutbound("nothing to see here", 6))).toBeNull();
    expect(shouldHoldOutbound(sweepOutbound("nothing to see here", 6))).toBe(false);
  });

  it("redacts overlapping categories in one pass-chain", () => {
    const result = redactOutbound(`db ${DATABASE_URL} and key ${API_KEY}`, 7);
    expect(result.text).not.toContain("hunter2");
    expect(result.text).not.toContain(API_KEY);
    expect(result.text).toContain("[REDACTED:DATABASE-URL]");
    expect(result.text).toContain("[REDACTED:API-KEY]");
  });

  it("separates credential material from file names and pii", () => {
    expect(containsSecretMaterial(API_KEY)).toBe(true);
    expect(containsSecretMaterial("-----BEGIN PRIVATE KEY-----")).toBe(true);
    expect(containsSecretMaterial("notes.zip")).toBe(false);
    expect(containsSecretMaterial("person@example.com")).toBe(false);
  });

  it("tracks rotation cadence and grace", () => {
    expect(rotationDaysLeft("api-key", 0, 0)).toBe(90);
    expect(rotationOverdue("api-key", 0, 91 * 86_400_000)).toBe(false);
    expect(rotationOverdue("api-key", 0, 98 * 86_400_000)).toBe(true);

    const ledger = new VaultRotationLedger();
    ledger.register("api-key", 0);
    expect(ledger.status("api-key", 0).state).toBe("ok");
    expect(ledger.status("api-key", 90 * 86_400_000).state).toBe("due-soon");
    expect(ledger.status("api-key", 100 * 86_400_000).state).toBe("overdue");
    expect(ledger.status("bearer-token", 0).state).toBe("never-rotated");
    expect(ledger.overdue(100 * 86_400_000)).toEqual(["api-key"]);
    expect(ledger.neverRotated()).toHaveLength(15);
    expect(() => ledger.register("nope" as VaultCategory, 0)).toThrow(VaultGuardError);
    expect(() => ledger.register("api-key", -1)).toThrow(VaultGuardError);
  });

  it("flags vault hygiene issues from metadata only", () => {
    const now = 100 * 86_400_000;
    const issues = checkVaultHygiene(
      [
        { ref: "a", category: "api-key", lastRotatedAt: 0, backend: "memory" },
        { ref: "b", category: "bearer-token", lastRotatedAt: null, backend: "os-vault" },
        { ref: "c", category: "api-key", lastRotatedAt: 0, backend: "os-vault" },
        { ref: "d", category: "api-key", lastRotatedAt: now, backend: "os-vault" },
      ],
      now,
    );
    const codes = issues.map((issue) => issue.code);
    expect(codes.filter((code) => code === "memory-backend")).toHaveLength(1);
    expect(codes.filter((code) => code === "never-rotated")).toHaveLength(1);
    expect(codes.filter((code) => code === "rotation-overdue")).toHaveLength(2);
    expect(issues.find((issue) => issue.ref === "a")?.code).toBe("memory-backend");
  });

  it("counts sweeps and leaks in the stateful wrapper", () => {
    const sweep = new OutboundSweep();
    expect(sweep.inspect("clean text", 1).held).toBe(false);
    expect(sweep.inspect(`key ${API_KEY}`, 2).held).toBe(true);
    const stats = sweep.stats();
    expect(stats.sweeps).toBe(2);
    expect(stats.leaks).toBe(1);
    expect(stats.severe).toBe(1);
    expect(stats.leakRate).toBe(0.5);
    sweep.reset();
    expect(sweep.stats().sweeps).toBe(0);
  });

  it("rejects an unknown category by name, not by accident", () => {
    expect(() => scanByCategory("nope", "text", 1)).toThrow(VaultGuardError);
    const guard = VAULT_GUARDS[0]!;
    expect(scanVaultGuard(guard, "plain text", 1).severity).toBe("none");
  });
});
