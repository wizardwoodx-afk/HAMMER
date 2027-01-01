import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SkillSummary } from "@shared/types";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import type { OsSkill } from "@/lib/types/selfimpulse";
import { SkillsTab } from "./skills-tab";

const HUB_ROWS = [
  {
    id: "skill_brand_voice",
    name: "Brand voice",
    description: "Keeps copy aligned with the product tone.",
    category: "design",
    tags: ["copy", "tone"],
    source: "marketplace",
    modality: "tool",
  },
  {
    id: "skill_sql_explorer",
    name: "SQL explorer",
    description: "Inspects schemas and runs read-only queries.",
    category: "development",
    tags: ["sql", "database"],
    source: "builtin",
    modality: "tool",
  },
];

function summary(over: Partial<SkillSummary>): SkillSummary {
  return {
    id: "brand-voice",
    name: "Brand voice",
    description: "Keeps copy aligned with the product tone.",
    source: "local",
    files: 1,
    updatedAt: "2026-12-20T00:00:00.000Z",
    ...over,
  };
}

function osSkill(over: Partial<OsSkill>): OsSkill {
  return {
    id: "sql-explorer",
    slug: "sql-explorer",
    name: "SQL explorer",
    version: "local",
    description: "Inspects schemas",
    author: "workspace",
    installs: 0,
    yaml: "",
    commands: [],
    installedOn: [],
    tools: [],
    updatedAt: "2026-12-20T00:00:00.000Z",
    official: false,
    ...over,
  };
}

function Harness() {
  const skills = useOsBoot((s) => s.data.skills);
  return <SkillsTab skills={skills} agents={[]} />;
}

beforeEach(() => {
  useOsBoot.setState((s) => ({
    ...s,
    loaded: { ...s.loaded, skills: true },
    error: null,
    data: { ...s.data, skills: [] },
  }));
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function setBridge(bridge: Record<string, unknown>): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = bridge;
}

describe("Settings · Skills hub and registry", () => {
  it("lists hub skills, filters them, and refreshes installed skills after install", async () => {
    const installed = [summary({})];
    const skillsHubList = vi.fn(async () => HUB_ROWS);
    const skillsHubInstall = vi.fn(async () => installed);
    const listSkills = vi.fn(async () => installed);
    setBridge({ skillsHubList, skillsHubInstall, listSkills });

    render(<Harness />);

    expect(await screen.findByText("Brand voice")).toBeTruthy();
    expect(screen.getByText("SQL explorer")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Search the skill hub"), {
      target: { value: "sql" },
    });
    expect(screen.queryByText("Brand voice")).toBeNull();
    expect(screen.getByText("SQL explorer")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Search the skill hub"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Install Brand voice" }));

    await waitFor(() => expect(skillsHubInstall).toHaveBeenCalledWith("skill_brand_voice"));
    expect(await screen.findByRole("button", { name: "Open Brand voice" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install Brand voice" })).toBeNull();
  });

  it("removes an installed local skill after confirmation", async () => {
    useOsBoot.setState((s) => ({
      ...s,
      data: { ...s.data, skills: [osSkill({})] },
    }));
    const skillsHubList = vi.fn(async () => []);
    const removeSkill = vi.fn(async () => []);
    setBridge({ skillsHubList, removeSkill });

    render(<Harness />);

    expect(await screen.findByText("SQL explorer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove SQL explorer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove skill" }));

    await waitFor(() => expect(removeSkill).toHaveBeenCalledWith("sql-explorer"));
    await waitFor(() => expect(useOsBoot.getState().data.skills).toHaveLength(0));
  });

  it("imports workspace skills and refreshes the installed list", async () => {
    const imported = [summary({ id: "workspace-skill", name: "Workspace skill" })];
    const skillsHubList = vi.fn(async () => []);
    const importWorkspaceSkills = vi.fn(async () => 2);
    const listSkills = vi.fn(async () => imported);
    setBridge({ skillsHubList, importWorkspaceSkills, listSkills });

    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: /Import workspace/ }));
    fireEvent.change(screen.getByLabelText("Workspace folder path"), {
      target: { value: "D:\\projects\\demo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import skills" }));

    await waitFor(() => expect(importWorkspaceSkills).toHaveBeenCalledWith("D:\\projects\\demo"));
    expect(await screen.findByRole("button", { name: "Open Workspace skill" })).toBeTruthy();
    expect(listSkills).toHaveBeenCalled();
  });
});
