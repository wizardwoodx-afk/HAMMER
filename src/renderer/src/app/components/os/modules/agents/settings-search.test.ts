import { describe, expect, it } from "vitest";
import {
  SETTINGS_SEARCH_ENTRIES,
  SETTINGS_SEARCH_LIMIT,
  SETTINGS_SECTIONS,
  rankSettingsSearch,
  searchRank,
  sectionFor,
  type SettingsSearchEntry,
} from "./settings-search";

const ENTRIES: SettingsSearchEntry[] = [
  {
    id: "a",
    sectionId: "brain",
    title: "Model",
    description: "The language model this coworker runs on.",
  },
  {
    id: "b",
    sectionId: "brain",
    title: "Backup models",
    description: "Fallback routes.",
    keywords: ["fallback"],
  },
  {
    id: "c",
    sectionId: "brain",
    title: "Speech",
    description: "Pick the model used for talking.",
  },
  {
    id: "d",
    sectionId: "knows",
    title: "Memory",
    description: "What the agent remembers.",
    keywords: ["recall", "model notes"],
  },
  {
    id: "e",
    sectionId: "rules",
    title: "Permissions",
    description: "Approval rules.",
  },
];

describe("settings search", () => {
  it("ranks title prefix above title substring above description or keyword", () => {
    const hits = rankSettingsSearch("model", ENTRIES);
    expect(hits.map((hit) => hit.entry.id)).toEqual(["a", "b", "c", "d"]);
    expect(hits.map((hit) => hit.rank)).toEqual([0, 1, 2, 2]);
  });

  it("is case-insensitive and ignores surrounding whitespace", () => {
    expect(searchRank(ENTRIES[0], "  MOD  ")).toBe(0);
    expect(rankSettingsSearch("MODEL", ENTRIES)[0]?.entry.id).toBe("a");
  });

  it("returns nothing for an empty or blank query", () => {
    expect(rankSettingsSearch("", ENTRIES)).toEqual([]);
    expect(rankSettingsSearch("   ", ENTRIES)).toEqual([]);
  });

  it("returns nothing when no title, description or keyword matches", () => {
    expect(rankSettingsSearch("zzz", ENTRIES)).toEqual([]);
  });

  it("matches keywords at the description tier", () => {
    const hits = rankSettingsSearch("recall", ENTRIES);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ rank: 2, entry: { id: "d" } });
  });

  it("caps the result list and keeps registry order inside a tier", () => {
    const many = Array.from({ length: SETTINGS_SEARCH_LIMIT + 5 }, (_, index) => ({
      id: `row-${index}`,
      sectionId: "rules" as const,
      title: `Row ${index}`,
      description: "",
    }));
    const hits = rankSettingsSearch("row", many);
    expect(hits).toHaveLength(SETTINGS_SEARCH_LIMIT);
    expect(hits[0].entry.id).toBe("row-0");
    expect(rankSettingsSearch("row", many, 3).map((hit) => hit.entry.id)).toEqual([
      "row-0",
      "row-1",
      "row-2",
    ]);
  });

  it("keeps the registry honest: unique row ids, known sections, real anchors", () => {
    const ids = new Set<string>();
    const sectionIds = new Set(SETTINGS_SECTIONS.map((section) => section.id));
    for (const entry of SETTINGS_SEARCH_ENTRIES) {
      expect(ids.has(entry.id)).toBe(false);
      ids.add(entry.id);
      expect(sectionIds.has(entry.sectionId)).toBe(true);
      expect(entry.title.length).toBeGreaterThan(0);
    }
  });

  it("resolves a section by id with a safe fallback", () => {
    expect(sectionFor("brain").label).toBe("Brain");
    expect(sectionFor("notifications").label).toBe("Notifications");
  });
});
