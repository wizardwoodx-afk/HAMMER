import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AgentPassport, ProofOfWorkCertificate, ProofOfWorkRecord, TeamPlaybook } from "@shared/types";
import { LedgerSection } from "./ledger";

function setBridge(bridge: unknown): void {
  if (bridge === null) delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  else (window as unknown as { selfimpulse?: unknown }).selfimpulse = bridge;
}

function passport(overrides?: Partial<AgentPassport>): AgentPassport {
  return {
    passportId: "ppt_1",
    agentId: "agent_coder",
    agentRole: "Coding specialist",
    principalName: "Owner",
    principalKeyId: "key_owner",
    capabilities: ["fs.read", "shell.exec"],
    allowedRoots: [],
    validFrom: new Date(Date.now() - 86_400_000).toISOString(),
    validUntil: new Date(Date.now() + 86_400_000).toISOString(),
    revoked: false,
    passportHash: "hash",
    signature: "sig",
    signerKeyId: "key_owner",
    issuedAt: new Date().toISOString(),
    ...overrides,
  };
}

function record(overrides?: Partial<ProofOfWorkRecord>): ProofOfWorkRecord {
  return {
    proofId: "proof_1",
    teamSessionId: "team_1",
    stepOrTaskId: "task_1",
    authorName: "Architect",
    roleId: "role_architect",
    isAgent: true,
    timestamp: new Date().toISOString(),
    summary: "Wrote the architecture spec",
    inputDigest: "in",
    outputDigest: "out",
    verificationPassed: true,
    prevHash: "prev",
    recordHash: "hash",
    signature: "sig",
    keyId: "key_team",
    ...overrides,
  };
}

function playbook(overrides?: Partial<TeamPlaybook>): TeamPlaybook {
  return {
    id: "pb_1",
    title: "Feature sprint",
    description: "Plan, code and verify",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    roles: [{ id: "r1", name: "Architect", title: "System designer", isAgent: true }],
    steps: [{ id: "s1", title: "Plan", roleId: "r1", prompt: "Plan" }],
    tags: ["engineering"],
    ...overrides,
  };
}

function certificate(overrides?: Partial<ProofOfWorkCertificate>): ProofOfWorkCertificate {
  return {
    certificateId: "cert_1",
    teamSessionId: "team_1",
    issuedAt: new Date().toISOString(),
    totalProofs: 1,
    verifiedCount: 1,
    merkleRoot: "root_abc",
    proofs: [record()],
    signature: "cert_sig",
    signerKeyId: "key_team",
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  setBridge(null);
});

describe("LedgerSection", () => {
  it("shows unavailable states honestly when the bridge is missing", () => {
    render(<LedgerSection />);
    expect(screen.getByText("The desktop app reads agent passports.")).toBeTruthy();
    expect(screen.getByText("The desktop app reads proof records.")).toBeTruthy();
    expect(screen.getByText("The desktop app reads team playbooks.")).toBeTruthy();
  });

  it("verifies an agent passport and shows the verdict", async () => {
    const verify = vi.fn(async () => ({ valid: false, reason: "Passport has been revoked: key rotated" }));
    setBridge({
      passportList: vi.fn(async () => [passport()]),
      passportVerify: verify,
      proofOfWorkList: vi.fn(async () => []),
      teamPlaybookList: vi.fn(async () => []),
    });

    render(<LedgerSection />);
    expect(await screen.findByText("Coding specialist")).toBeTruthy();
    expect(screen.getByText("agent_coder")).toBeTruthy();
    expect(screen.getByText("fs.read")).toBeTruthy();
    expect(screen.getByText("shell.exec")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(verify).toHaveBeenCalledWith("ppt_1"));
    expect(await screen.findByText(/Not valid: Passport has been revoked/)).toBeTruthy();
  });

  it("reports a valid passport verdict", async () => {
    setBridge({
      passportList: vi.fn(async () => [passport()]),
      passportVerify: vi.fn(async () => ({ valid: true })),
      proofOfWorkList: vi.fn(async () => []),
      teamPlaybookList: vi.fn(async () => []),
    });

    render(<LedgerSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Verify" }));
    expect(await screen.findByText("Valid")).toBeTruthy();
  });

  it("lists signed proof records and exports a certificate when the group is clean", async () => {
    const exportCertificate = vi.fn(async () => certificate());
    setBridge({
      passportList: vi.fn(async () => []),
      proofOfWorkList: vi.fn(async () => [record()]),
      proofOfWorkExportCertificate: exportCertificate,
      teamPlaybookList: vi.fn(async () => []),
    });

    render(<LedgerSection />);
    expect(await screen.findByText("Wrote the architecture spec")).toBeTruthy();
    expect(screen.getByText("Architect")).toBeTruthy();
    expect(screen.getByText("role_architect")).toBeTruthy();
    expect(screen.getByText("Verified")).toBeTruthy();
    expect(screen.getByText("key_team")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Export certificate" }));
    await waitFor(() => expect(exportCertificate).toHaveBeenCalledWith({ teamSessionId: "team_1" }));
    expect(await screen.findByText("Certificate cert_1")).toBeTruthy();
  });

  it("withholds certificate export for a group with an unverified record", async () => {
    setBridge({
      passportList: vi.fn(async () => []),
      proofOfWorkList: vi.fn(async () => [record({ verificationPassed: false })]),
      teamPlaybookList: vi.fn(async () => []),
    });

    render(<LedgerSection />);
    expect(await screen.findByText("Not verified")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Export certificate" })).toBeNull();
    expect(screen.getByText(/Export waits until every record in this session is verified and signed/)).toBeTruthy();
  });

  it("lists playbooks and deletes one after confirmation", async () => {
    const remove = vi.fn(async () => true);
    const book: TeamPlaybook = {
      id: "pb_1",
      title: "Feature sprint",
      description: "Plan, code and verify",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      roles: [{ id: "r1", name: "Architect", title: "System designer", isAgent: true }],
      steps: [{ id: "s1", title: "Plan", roleId: "r1", prompt: "Plan" }],
      tags: ["engineering"],
    };
    setBridge({
      passportList: vi.fn(async () => []),
      proofOfWorkList: vi.fn(async () => []),
      teamPlaybookList: vi.fn(async () => [book]),
      teamPlaybookDelete: remove,
    });

    render(<LedgerSection />);
    expect(await screen.findByText("Feature sprint")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("pb_1"));
    await waitFor(() => expect(screen.queryByText("Feature sprint")).toBeNull());
  });

  it("saves a team session as a playbook through the bridge", async () => {
    const book = playbook({ id: "pb_new", title: "Release train" });
    const snapshot = vi.fn(async () => book);
    setBridge({
      passportList: vi.fn(async () => []),
      proofOfWorkList: vi.fn(async () => []),
      teamPlaybookList: vi.fn(async () => []),
      teamPlaybookSnapshot: snapshot,
    });

    render(<LedgerSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Save a session as playbook" }));
    fireEvent.change(screen.getByLabelText("Team session id"), { target: { value: "task_123" } });
    fireEvent.change(screen.getByLabelText("Playbook title"), { target: { value: "Release train" } });
    fireEvent.change(screen.getByLabelText("Playbook description"), { target: { value: "Ship and verify" } });
    fireEvent.click(screen.getByRole("button", { name: "Save playbook" }));

    await waitFor(() =>
      expect(snapshot).toHaveBeenCalledWith({ sessionId: "task_123", title: "Release train", description: "Ship and verify" }),
    );
    expect(await screen.findByText("Saved Release train from session task_123.")).toBeTruthy();
  });

  it("shows an error when the session snapshot fails", async () => {
    setBridge({
      passportList: vi.fn(async () => []),
      proofOfWorkList: vi.fn(async () => []),
      teamPlaybookList: vi.fn(async () => []),
      teamPlaybookSnapshot: vi.fn(async () => {
        throw new Error("Session not found");
      }),
    });

    render(<LedgerSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Save a session as playbook" }));
    fireEvent.change(screen.getByLabelText("Team session id"), { target: { value: "missing" } });
    fireEvent.change(screen.getByLabelText("Playbook title"), { target: { value: "Release train" } });
    fireEvent.click(screen.getByRole("button", { name: "Save playbook" }));

    expect(await screen.findByText("Could not save the playbook: Session not found")).toBeTruthy();
  });

  it("instantiates a playbook in a workspace and shows the created task ids", async () => {
    const instantiate = vi.fn(async () => ({ taskIds: ["task_a", "task_b"] }));
    setBridge({
      passportList: vi.fn(async () => []),
      proofOfWorkList: vi.fn(async () => []),
      teamPlaybookList: vi.fn(async () => [playbook()]),
      teamPlaybookInstantiate: instantiate,
    });

    render(<LedgerSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Use playbook" }));
    fireEvent.change(screen.getByLabelText("Workspace path for Feature sprint"), {
      target: { value: "D:\\work\\project" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create tasks" }));

    await waitFor(() =>
      expect(instantiate).toHaveBeenCalledWith({ playbookId: "pb_1", workspacePath: "D:\\work\\project" }),
    );
    expect(await screen.findByText(/Started 2 tasks/)).toBeTruthy();
    expect(screen.getByText("task_a")).toBeTruthy();
    expect(screen.getByText("task_b")).toBeTruthy();
  });

  it("states when snapshot and instantiate are unavailable outside the desktop app", async () => {
    setBridge({
      passportList: vi.fn(async () => []),
      proofOfWorkList: vi.fn(async () => []),
      teamPlaybookList: vi.fn(async () => [playbook()]),
    });

    render(<LedgerSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Save a session as playbook" }));
    expect(screen.getByText("Saving a playbook needs the desktop app.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save playbook" }).hasAttribute("disabled")).toBe(true);

    fireEvent.click(await screen.findByRole("button", { name: "Use playbook" }));
    expect(screen.getByText("Starting a playbook needs the desktop app.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create tasks" }).hasAttribute("disabled")).toBe(true);
  });
});
