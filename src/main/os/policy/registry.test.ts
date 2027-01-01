/**
 * Registry + provenance tests — per-space seeds, registration guards
 * (junk refused, 'never' rows cannot be widened), snapshot isolation, and
 * the provenance ledger machinery the escalation reads.
 */

import { describe, expect, it } from "vitest";
import { fixedClock } from "@/main/os/kernel/clock";
import {
  DESK_POLICY_SEED,
  HOME_POLICY_SEED,
  ProvenanceBuilder,
  ToolPolicyRegistry,
  agentLedger,
  hasUntrustedProvenance,
  isTrustedOrigin,
  scanArgsForUntrusted,
  seedFor,
  untrustedTags,
  userLedger,
} from "@/main/os/policy";
import type { ProvenanceTag } from "./types";

/* ------------------------------------------------------------------ */
/* Registry                                                            */
/* ------------------------------------------------------------------ */

describe("ToolPolicyRegistry", () => {
  it("seeds from the curated policy table for its space", () => {
    const home = new ToolPolicyRegistry("home");
    expect(home.space).toBe("home");
    expect(home.levelOf("journal_entry_write")).toBe("notify");
    expect(home.levelOf("trip_option_draft")).toBe("free");
    expect(home.levelOf("message_send")).toBe("confirm");
    expect(home.levelOf("payment_initiate")).toBe("unlock");
    expect(home.levelOf("off_record_chat")).toBe("free");
    expect(home.levelOf("crisis_resources")).toBe("free");

    const desk = new ToolPolicyRegistry("desk");
    expect(desk.levelOf("code_run_sandbox")).toBe("free");
    expect(desk.levelOf("email_send")).toBe("confirm");
    expect(desk.levelOf("deploy_or_sign")).toBe("unlock");
    expect(desk.levelOf("self_permission_edit")).toBe("never");
    expect(desk.levelOf("audit_log_edit")).toBe("never");
    expect(desk.levelOf("memory_bulk_delete")).toBe("unlock");

    expect(seedFor("home")).toBe(HOME_POLICY_SEED);
    expect(seedFor("desk")).toBe(DESK_POLICY_SEED);
  });

  it("defaults unknown tools to 'never' (default deny)", () => {
    const registry = new ToolPolicyRegistry("home");
    expect(registry.levelOf("totally_unregistered")).toBe("never");
    expect(registry.has("totally_unregistered")).toBe(false);
    expect(registry.rowOf("totally_unregistered")).toBeNull();
  });

  it("refuses junk registrations (zod-validated, fail closed)", () => {
    const registry = new ToolPolicyRegistry("desk");
    expect(() => registry.register({ name: "Bad-Name", level: "free", reversible: true, externalSideEffect: false }))
      .toThrowError(/failed validation/);
    expect(() =>
      registry.register({ name: "ok_name", level: "sometimes" as never, reversible: true, externalSideEffect: false }),
    ).toThrowError(/failed validation/);
    expect(registry.has("ok_name")).toBe(false);
  });

  it("cannot widen a tool sealed at 'never'", () => {
    const registry = new ToolPolicyRegistry("desk");
    expect(() =>
      registry.register({ name: "self_permission_edit", level: "free", reversible: true, externalSideEffect: false }),
    ).toThrowError(/sealed at 'never'/);
    expect(registry.levelOf("self_permission_edit")).toBe("never");
    // re-registering the same 'never' row is accepted (idempotent boot)
    expect(() =>
      registry.register({ name: "self_permission_edit", level: "never", reversible: false, externalSideEffect: false }),
    ).not.toThrow();
  });

  it("register / unregister drive the live table", () => {
    const registry = new ToolPolicyRegistry("home");
    registry.register({ name: "weather_lookup", level: "free", reversible: true, externalSideEffect: false });
    expect(registry.levelOf("weather_lookup")).toBe("free");
    expect(registry.rowOf("weather_lookup")).toEqual({ level: "free", reversible: true, externalSideEffect: false });
    expect(registry.unregister("weather_lookup")).toBe(true);
    expect(registry.unregister("weather_lookup")).toBe(false);
    expect(registry.levelOf("weather_lookup")).toBe("never");
  });

  it("table() is an isolated snapshot", () => {
    const registry = new ToolPolicyRegistry("home");
    const snapshot = registry.table();
    registry.register({ name: "later_tool", level: "notify", reversible: true, externalSideEffect: false });
    expect(snapshot.get("later_tool")).toBeUndefined(); // snapshot predates the registration
    expect(registry.table().get("later_tool")).toBeDefined();
    expect(registry.names()).toContain("journal_entry_write");
    expect(registry.names().every((n) => n === [...registry.names()].sort()[registry.names().indexOf(n)])).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Provenance                                                          */
/* ------------------------------------------------------------------ */

describe("ProvenanceBuilder", () => {
  const clock = fixedClock("2025-06-01T10:00:00Z");

  it("seeds the user message as a trusted tag with a blind ref", () => {
    const builder = new ProvenanceBuilder(clock);
    const tag = builder.seedWithUserMessage("book the flight on Friday");
    expect(tag.origin).toBe("user");
    expect(tag.at).toBe(clock.iso());
    expect(tag.ref).toMatch(/^user-msg:[0-9a-f]{16}$/);
    expect(tag.ref).not.toContain("flight");
    expect(builder.ledger()).toEqual([tag]);
  });

  it("adds every untrusted origin with its ref and the injected clock's time", () => {
    const builder = new ProvenanceBuilder(clock);
    builder.seedWithUserMessage("check this");
    builder.addFile("fil_0001");
    builder.addEmail("eml_0002");
    builder.addWeb("https://example.com/post");
    builder.addConnector("con_gmail_0003");
    const ledger = builder.ledger();
    expect(ledger.map((t) => t.origin)).toEqual(["user", "file", "email", "web", "connector"]);
    expect(ledger.every((t) => t.at === clock.iso())).toBe(true);
    expect(builder.size()).toBe(5);
  });

  it("returns an isolated ledger copy and can reset", () => {
    const builder = new ProvenanceBuilder(clock);
    builder.addFile("fil_0001");
    const ledger = builder.ledger() as ProvenanceTag[];
    ledger.push({ origin: "web", ref: "injected", at: clock.iso() });
    expect(builder.size()).toBe(1);
    builder.reset();
    expect(builder.size()).toBe(0);
    expect(builder.ledger()).toHaveLength(0);
  });
});

describe("ledger helpers", () => {
  const clock = fixedClock("2025-06-01T10:00:00Z");

  it("userLedger / agentLedger construct one trusted tag each", () => {
    expect(userLedger("usr_msg_1", clock)).toEqual([{ origin: "user", ref: "usr_msg_1", at: clock.iso() }]);
    expect(agentLedger("reply_1", clock)).toEqual([{ origin: "agent", ref: "reply_1", at: clock.iso() }]);
  });

  it("untrustedTags / hasUntrustedProvenance split on the origin", () => {
    const ledger = [...userLedger("u", clock), ...agentLedger("a", clock)];
    expect(isTrustedOrigin("user")).toBe(true);
    expect(isTrustedOrigin("agent")).toBe(true);
    expect(isTrustedOrigin("file")).toBe(false);
    expect(untrustedTags(ledger)).toHaveLength(0);
    expect(hasUntrustedProvenance(ledger)).toBe(false);

    const withWeb: readonly ProvenanceTag[] = [...ledger, { origin: "web", ref: "page", at: clock.iso() }];
    expect(untrustedTags(withWeb).map((t) => t.origin)).toEqual(["web"]);
    expect(hasUntrustedProvenance(withWeb)).toBe(true);
  });

  it("scanArgsForUntrusted returns the full ledger (conservative first cut)", () => {
    const ledger: readonly ProvenanceTag[] = [
      ...userLedger("u", clock),
      { origin: "email", ref: "eml_9", at: clock.iso() },
    ];
    const scanned = scanArgsForUntrusted({ body: "quoted text" }, ledger);
    expect(scanned).toEqual(ledger);
    expect(scanArgsForUntrusted({}, [])).toEqual([]);
  });
});
