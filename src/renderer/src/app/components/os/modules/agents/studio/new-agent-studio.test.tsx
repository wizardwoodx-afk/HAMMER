import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { engineSpec } from "@shared/engines";
import type { KnowledgeItem } from "../agent-knowledge";
import { AvatarPreviewStudio } from "./avatar-preview-studio";
import { EngineRuntimePanel } from "./engine-runtime-panel";
import { EngineSelector, stripEnginePrefix } from "./engine-selector";
import {
  BACKGROUND_RESEARCH_DIRECTIVE,
  KnowledgeComposer,
  composeStudioInstructions,
  parseReferenceLink,
} from "./knowledge-composer";

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("stripEnginePrefix", () => {
  it("removes single and duplicated leading engine prefixes", () => {
    expect(
      stripEnginePrefix(
        "PersonalSpace · PersonalSpace · Private life, kept local.",
        "PersonalSpace",
      ),
    ).toBe("Private life, kept local.");
    expect(
      stripEnginePrefix("WorkSpace · Governed execution.", "WorkSpace"),
    ).toBe("Governed execution.");
    expect(stripEnginePrefix("Clean summary text.", "PersonalSpace")).toBe(
      "Clean summary text.",
    );
  });
});

describe("EngineSelector", () => {
  it("renders both engine cards without duplicate display-name prefixes", () => {
    render(<EngineSelector value={null} onChange={vi.fn()} />);
    expect(screen.getByText("PersonalSpace")).toBeTruthy();
    expect(screen.getByText("WorkSpace")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/PersonalSpace\s*·\s*PersonalSpace/);
    expect(document.body.textContent).not.toMatch(/WorkSpace\s*·\s*WorkSpace/);
  });

  it("displays real backend-bound specs when PersonalSpace or WorkSpace is selected", () => {
    const personalSpec = engineSpec("personal");
    const workSpec = engineSpec("work");
    const { rerender } = render(
      <EngineSelector value="personal" onChange={vi.fn()} />,
    );
    expect(screen.getByText("Tool Allowlist")).toBeTruthy();
    expect(screen.getByText("Permission Law")).toBeTruthy();
    expect(screen.getByText("Isolated Memory Layer")).toBeTruthy();
    expect(screen.getByText(personalSpec.memoryLayer.label)).toBeTruthy();
    expect(screen.getAllByText(new RegExp(personalSpec.memoryLayer.dbFile)).length).toBeGreaterThan(0);

    rerender(<EngineSelector value="work" onChange={vi.fn()} />);
    expect(screen.getByText(workSpec.memoryLayer.label)).toBeTruthy();
    expect(screen.getAllByText(new RegExp(workSpec.memoryLayer.dbFile)).length).toBeGreaterThan(0);
    expect(screen.getByText("2-stage (C1 + C2)")).toBeTruthy();
  });
});

describe("KnowledgeComposer", () => {
  it("parses valid links and rejects invalid strings", () => {
    expect(parseReferenceLink("https://www.docs.example.com/guide")).toEqual({
      url: "https://www.docs.example.com/guide",
      domain: "docs.example.com",
    });
    expect(parseReferenceLink("example.org/spec")).toEqual({
      url: "https://example.org/spec",
      domain: "example.org",
    });
    expect(parseReferenceLink("not a url")).toBeNull();
    expect(parseReferenceLink("javascript:alert(1)")).toBeNull();
  });

  it("only includes the honest web research directive when toggled on", () => {
    expect(composeStudioInstructions("Be terse.", [], false)).toBe("Be terse.");
    expect(composeStudioInstructions("Be terse.", [], true)).toContain(
      BACKGROUND_RESEARCH_DIRECTIVE,
    );
    expect(composeStudioInstructions("", [], false)).toBe("");
  });

  it("inserts templates, stages dropped files, and manages link chips", () => {
    let brief = "";
    let items: KnowledgeItem[] = [];
    const onBriefChange = vi.fn((next: string) => {
      brief = next;
    });
    const onAddItems = vi.fn((added: KnowledgeItem[]) => {
      items = [...items, ...added];
    });
    const onRemoveItem = vi.fn((id: string) => {
      items = items.filter((item) => item.id !== id);
    });
    const onBackgroundResearchChange = vi.fn();

    const { rerender } = render(
      <KnowledgeComposer
        agentName="Vela"
        roleDescription="Release engineer"
        briefText={brief}
        onBriefChange={onBriefChange}
        items={items}
        onAddItems={onAddItems}
        onRemoveItem={onRemoveItem}
        backgroundResearch={false}
        onBackgroundResearchChange={onBackgroundResearchChange}
        onPickFiles={vi.fn(async () => {})}
      />,
    );

    // Role brief template
    fireEvent.click(screen.getByRole("button", { name: "Chief of staff" }));
    expect(onBriefChange).toHaveBeenCalledTimes(1);
    expect(brief).toContain("Vela");

    // Drag and drop file
    const dropzone = screen.getByText(/Drop documents here/).closest(".si-dropzone")!;
    const file = new File(["hello"], "runbook.md", { type: "text/markdown" });
    fireEvent.dragOver(dropzone, { dataTransfer: { files: [file] } });
    fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });
    expect(onAddItems).toHaveBeenCalledTimes(1);
    expect(items[0]?.kind).toBe("file");
    expect(items[0]?.label).toBe("runbook.md");

    // Invalid link rejected inline
    const linkInput = screen.getByLabelText("Link for the new agent to know");
    fireEvent.change(linkInput, { target: { value: "invalid url" } });
    fireEvent.click(screen.getByRole("button", { name: "Add link" }));
    expect(screen.getByRole("alert").textContent).toContain("Enter a valid http(s) URL");

    // Valid link added as domain chip
    fireEvent.change(linkInput, { target: { value: "https://docs.example.com/api" } });
    fireEvent.click(screen.getByRole("button", { name: "Add link" }));
    rerender(
      <KnowledgeComposer
        agentName="Vela"
        roleDescription="Release engineer"
        briefText={brief}
        onBriefChange={onBriefChange}
        items={items}
        onAddItems={onAddItems}
        onRemoveItem={onRemoveItem}
        backgroundResearch={false}
        onBackgroundResearchChange={onBackgroundResearchChange}
        onPickFiles={vi.fn(async () => {})}
      />,
    );
    expect(screen.getByText("docs.example.com")).toBeTruthy();
    expect(screen.getByText("runbook.md")).toBeTruthy();

    // Remove link chip
    fireEvent.click(screen.getByRole("button", { name: "Remove docs.example.com" }));
    expect(onRemoveItem).toHaveBeenCalled();

    // Toggle research directive
    fireEvent.click(screen.getByRole("switch", { name: "Background web research" }));
    expect(onBackgroundResearchChange).toHaveBeenCalledWith(true);
  });
});

describe("AvatarPreviewStudio", () => {
  it("renders tracking gaze, live AVATAR_EXPRESSIONS chips, and randomize action", () => {
    const onRandomize = vi.fn();
    const onExpressionChange = vi.fn();
    const { rerender } = render(
      <AvatarPreviewStudio
        face="~round.plush.bead.none.none.none.bone"
        liveName="Vela"
        onFaceChange={vi.fn()}
        onRandomize={onRandomize}
        expression="idle"
        onExpressionChange={onExpressionChange}
      />,
    );

    const preview = screen.getByRole("img", { name: "Avatar preview for Vela" });
    expect(preview.querySelector("[data-gaze-track]")).toBeTruthy();
    expect(
      preview.querySelector("[data-avatar-face]")?.getAttribute("data-expression"),
    ).toBe("idle");

    fireEvent.click(screen.getByRole("button", { name: "Thinking" }));
    expect(onExpressionChange).toHaveBeenCalledWith("thinking");

    rerender(
      <AvatarPreviewStudio
        face="~round.plush.bead.none.none.none.bone"
        liveName="Vela"
        onFaceChange={vi.fn()}
        onRandomize={onRandomize}
        expression="thinking"
        onExpressionChange={onExpressionChange}
      />,
    );
    expect(
      preview.querySelector("[data-avatar-face]")?.getAttribute("data-expression"),
    ).toBe("thinking");
    expect(
      preview.querySelector("[data-avatar-face]")?.getAttribute("data-expression-explicit"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Randomize avatar" }));
    expect(onRandomize).toHaveBeenCalledTimes(1);
  });
});

describe("EngineRuntimePanel", () => {
  it("renders honest unavailable states with zero fake metrics when IPC bridges are absent", async () => {
    render(<EngineRuntimePanel agentId="agt_1" engineId="personal" />);
    expect(
      await screen.findByText(/The isolated memory bridge is unavailable in this window/),
    ).toBeTruthy();
    expect(
      screen.getByText(/The durable execution bridge is unavailable in this window/),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "PersonalSpace Private Vault" }),
    ).toBeTruthy();
  });

  it("wires isolated memory stats/search/write/delete and durable controls to real IPC", async () => {
    const memoryStats = vi.fn(async () => ({
      engine: "work" as const,
      dbPath: "/tmp/work-memory.sqlite",
      inMemory: false,
      schemaVersion: 1,
      totalEntries: 1,
      activeEntries: 1,
      expiredEntries: 0,
      byCategory: { runbook: 1 },
      auditLogCount: 3,
      oldestEntryAt: null,
      newestEntryAt: null,
    }));
    const listMemory = vi.fn(async () => [
      {
        id: "mem_1",
        engine: "work" as const,
        category: "runbook",
        title: "Deploy checklist",
        content: "Verify migrations before rollout.",
        tags: [],
        agentId: "agt_1",
        provenance: {
          sourceType: "document" as const,
          sourceRef: "docs/deploy.md",
          inheritedPermission: "workspace-member" as const,
          verifiedAt: null,
        },
        metadata: {},
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        expiresAt: null,
      },
    ]);
    const searchMemory = vi.fn(async () => [
      {
        entry: (await listMemory())[0]!,
        score: 0.95,
        matchedTokens: ["deploy"],
        citation: {
          entryId: "mem_1",
          title: "Deploy checklist",
          sourceType: "document",
          sourceRef: "docs/deploy.md",
          inheritedPermission: "workspace-member",
          verifiedAt: null,
          snippet: "Verify migrations before rollout.",
        },
      },
    ]);
    const writeMemory = vi.fn(async () => (await listMemory())[0]!);
    const deleteMemory = vi.fn(async () => ({ deleted: true }));

    const telemetry = vi.fn(async () => ({
      capturedAt: Date.now(),
      parkedWaitingHuman: 2,
      parkedWaitingTimer: 1,
      oldestApprovalAgeMs: 12000,
      timerFiringLagMs: 0,
      timerFiringLagMaxMs: 0,
      staleFenceRejects: 4,
      unknownInvocations: 1,
      unknownLlmInvocations: 0,
      unknownToolMutations: 1,
      budgetHits: 0,
      driftAborts: 2,
      needsHumanCount: 1,
      activeKillSwitches: [],
    }));
    const listRuns = vi.fn(async () => ({
      runs: [
        {
          runId: "run_42",
          tenantId: "default",
          workflowName: "release",
          workflowVersion: "work@v2",
          state: "WAITING_HUMAN" as const,
          checkpointId: "ckpt_1",
          checkpointSeq: 2,
          fenceTok: 7,
          configRevision: "rev_1",
          deadlineAt: null,
          stepCount: 5,
          lastError: null,
          createdAt: 0,
          updatedAt: 0,
          parkedAt: 0,
        },
      ],
      pendingApprovals: [
        {
          approvalId: "apr_1",
          tenantId: "default",
          runId: "run_42",
          stepId: "step_3",
          op: "git.push",
          target: "origin/main",
          argsHash: "abc",
          policyVersion: "v2",
          configRevision: "rev_1",
          approver: null,
          status: "pending" as const,
          decisionNote: null,
          originalDeadlineAt: 999999,
          expiresAt: 999999,
          escalationLevel: 0,
          maxEscalations: 2,
          timeoutAction: "fail_closed" as const,
          createdAt: 0,
          decidedAt: null,
          consumedAt: null,
        },
      ],
      pendingTimers: [],
      activeKillSwitches: [],
    }));
    const approve = vi.fn(async () => ({ approvalId: "apr_1", status: "approved" }));
    const reject = vi.fn(async () => ({ approvalId: "apr_1", status: "rejected" }));
    const pauseRun = vi.fn(async () => ({ switchId: "sw_1", active: true }));
    const freezeSchedule = vi.fn(async () => ({ switchId: "sw_2", active: true }));
    const haltMutations = vi.fn(async () => ({ switchId: "sw_3", active: true }));
    const resumeMutations = vi.fn(async () => ({ resumed: true }));

    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      engine: { memoryStats, listMemory, searchMemory, writeMemory, deleteMemory },
      durable: {
        telemetry,
        listRuns,
        approve,
        reject,
        pauseRun,
        freezeSchedule,
        haltMutations,
        resumeMutations,
      },
    };

    render(<EngineRuntimePanel agentId="agt_1" engineId="work" />);

    expect(await screen.findByText("Deploy checklist")).toBeTruthy();
    expect(screen.getByText("Audit log")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText(/git\.push → origin\/main/)).toBeTruthy();

    // Search memory
    fireEvent.change(screen.getByLabelText("Search isolated memory"), {
      target: { value: "deploy" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(searchMemory).toHaveBeenCalledTimes(1));

    // Add memory entry
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }));
    fireEvent.change(screen.getByLabelText("Memory title"), {
      target: { value: "Rollback rule" },
    });
    fireEvent.change(screen.getByLabelText("Memory content"), {
      target: { value: "Tag stable before deploy." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save to vault" }));
    await waitFor(() => expect(writeMemory).toHaveBeenCalledTimes(1));

    // Delete memory entry
    fireEvent.click(screen.getByRole("button", { name: "Delete memory Deploy checklist" }));
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledTimes(1));

    // Approve & pause & halt mutations & freeze schedule
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Pause run run_42" }));
    await waitFor(() => expect(pauseRun).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Halt mutations" }));
    await waitFor(() => expect(haltMutations).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("Schedule id to freeze"), {
      target: { value: "sched_nightly" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Freeze schedule" }));
    await waitFor(() =>
      expect(freezeSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ scheduleId: "sched_nightly" }),
      ),
    );
  });
});
