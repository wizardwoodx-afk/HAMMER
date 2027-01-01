import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { OsAuditEvent } from "@/lib/types/selfimpulse";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { CompanyActivity } from "./company-activity";

afterEach(() => {
  cleanup();
  useSelfImpulse.setState({ activeModule: "home", securityTab: "posture" });
});

const event = (over: Partial<OsAuditEvent> = {}): OsAuditEvent => ({
  id: "audit-1",
  at: "2026-12-20T10:00:00.000Z",
  actorKind: "agent",
  actorId: "agent-atlas",
  action: "tool.call",
  target: "run_command",
  severity: "notice",
  detail: "ran a command",
  ...over,
});

describe("company activity routing", () => {
  it("opens the security audit ledger a row belongs to, not the posture tab", () => {
    useOsBoot.setState((s) => ({
      data: { ...s.data, auditEvents: [event()], agents: [], members: [] },
    }));
    render(<CompanyActivity />);

    fireEvent.click(screen.getByRole("button", { name: /tool\.call/ }));

    const state = useSelfImpulse.getState();
    expect(state.activeModule).toBe("security");
    expect(state.securityTab).toBe("audit");
  });
});
